// src/index.ts
import { startService } from "grid/server";

// src/app.ts
import { createApp } from "grid";
import { rateLimit } from "grid/middleware";
import { except } from "hono/combine";

// src/lib/log.ts
import { serviceLogger } from "grid/log";

// src/lib/env.ts
import { createEnvironment, requiredInProduction } from "grid/environment";
import { z } from "zod";
var environment = createEnvironment({
  MIMIR_API_KEY: z.string().min(32, "MIMIR_API_KEY must be at least 32 characters"),
  // The DigitalOcean Spaces bucket that keeps photos, and a key that can read,
  // write and delete in it. The endpoint is the region's, such as
  // https://nyc3.digitaloceanspaces.com. Outside production, unset turns photos off.
  SPACES_KEY: requiredInProduction(z.string()),
  SPACES_SECRET: requiredInProduction(z.string()),
  SPACES_REGION: requiredInProduction(z.string()),
  SPACES_BUCKET: requiredInProduction(z.string()),
  SPACES_ENDPOINT: requiredInProduction(z.string())
});

// src/lib/log.ts
var logger = serviceLogger("mimir", environment);

// src/middleware/api-key.ts
import { bearerAuth } from "hono/bearer-auth";
var apiKeyAuth = () => bearerAuth({ token: environment().MIMIR_API_KEY });

// src/middleware/user.ts
import { UserSchema } from "skuld";

// src/lib/errors.ts
import { HTTPException } from "grid";
var DATA_STATUS = {
  // Bifrost refuses with these too, so an app handles both the same way.
  not_authenticated: 401,
  role_required: 403,
  email_unverified: 403,
  "photo-not-yours": 400,
  "visit-outside-trip": 400,
  "stop-place-not-found": 400,
  "place-not-found": 404,
  "trip-not-found": 404,
  "record-not-found": 404,
  "folder-not-found": 404,
  "trip-days-exclude-visits": 409,
  "photo-missing": 409,
  "too-many-places": 409,
  "too-many-visits": 409,
  "too-many-trips": 409,
  "too-many-regions": 409,
  "too-many-records": 409,
  "too-many-folders": 409
};
var DataError = class extends HTTPException {
  constructor(code, message) {
    super(DATA_STATUS[code], { message });
    this.code = code;
    this.name = "DataError";
  }
  code;
};

// src/middleware/user.ts
var USER_HEADER = "x-mimir-user";
var ForwardedUserSchema = UserSchema.pick({
  id: true,
  roles: true,
  is_verified: true
});
function parse(header) {
  if (!header) return null;
  try {
    const parsed = ForwardedUserSchema.safeParse(JSON.parse(header));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
function forwardedUser() {
  return async (c, next) => {
    c.set("user", parse(c.req.header(USER_HEADER)));
    await next();
    c.header("cache-control", "private, no-store");
  };
}
function userKey(c) {
  return c.get("user")?.id ?? "";
}
function requireUser(c) {
  const user = c.get("user");
  if (!user) throw new DataError("not_authenticated", "Not authenticated");
  return user;
}
function requireRole(role) {
  return async (c, next) => {
    const user = requireUser(c);
    if (!user.roles.includes(role)) {
      throw new DataError("role_required", `The ${role} role is required`);
    }
    if (!user.is_verified) {
      throw new DataError("email_unverified", "Verify your email to make changes");
    }
    await next();
  };
}

// src/routes/account.ts
import { createRoute } from "@hono/zod-openapi";
import { createRouter, errorResponse, jsonResponse } from "grid";

// src/handlers/documents.ts
import { sql } from "saga";

// src/lib/db.ts
import { createDb } from "saga";
var db = createDb(() => {
  const env = environment();
  return { url: env.DATABASE_URL, ca: env.DATABASE_CA_CERT, logger: logger() };
});

// src/handlers/documents.ts
async function readDocument(userId, name, q = db) {
  const row = await q.first(
    sql`SELECT value FROM documents WHERE user_id = ${userId} AND name = ${name}`
  );
  return row?.value;
}
function changeDocument(userId, name, change) {
  return changeDocuments(userId, [name], async ([document], tx) => {
    const { result, value } = await change(document, tx);
    return { result, values: [value] };
  });
}
function changeDocuments(userId, names2, change) {
  return db.tx(async (tx) => {
    for (const name of [...names2].sort()) {
      await tx.exec(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${userId}::text || ':' || ${name}::text, 0))`
      );
    }
    const documents = [];
    for (const name of names2) documents.push(await readDocument(userId, name, tx));
    const { result, values } = await change(documents, tx);
    for (const [index, name] of names2.entries()) {
      const value = values[index];
      if (value === void 0) continue;
      await tx.exec(sql`
				INSERT INTO documents (user_id, name, value)
				VALUES (${userId}, ${name}, ${sql.json(value)}::jsonb)
				ON CONFLICT (user_id, name) DO UPDATE SET value = EXCLUDED.value, updated_at = now()
			`);
    }
    return result;
  });
}
async function deleteDocuments(userId) {
  await db.exec(sql`DELETE FROM documents WHERE user_id = ${userId}`);
}

// src/lib/is-record.ts
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// src/lib/schemas.ts
import { z as z2 } from "@hono/zod-openapi";
var MAX_TEXT = 2e3;
var MAX_RATING = 5;
var MAX_WEEK = 19;
var MAX_GAMES = 32;
var MAX_LINE = 50;
var MAX_PHOTOS = 12;
var MAX_PLACE_VISITS = 200;
var MAX_REGION = 100;
var isStorable = (value) => value.isWellFormed() && !value.includes("\0");
var NOT_STORABLE = "has a character that can\u2019t be saved.";
var text = (field) => z2.string(`\`${field}\` is required.`).trim().min(1, `\`${field}\` is required.`).max(MAX_TEXT, `\`${field}\` must be at most ${MAX_TEXT} characters.`).refine(isStorable, `\`${field}\` ${NOT_STORABLE}`);
var optionalText = (field) => z2.string().trim().max(MAX_TEXT, `\`${field}\` must be at most ${MAX_TEXT} characters.`).refine(isStorable, `\`${field}\` ${NOT_STORABLE}`).optional();
function isWebAddress(value) {
  if (/^https?:/i.test(value)) return URL.canParse(value);
  const url = URL.parse(`https://${value}`);
  return url !== null && url.username === "" && /\.(?:[a-z]{2,}|xn--[a-z0-9-]+)$/i.test(url.hostname);
}
var webAddress = (field) => z2.string().trim().max(MAX_TEXT, `\`${field}\` must be at most ${MAX_TEXT} characters.`).refine(
  (value) => isStorable(value) && isWebAddress(value),
  `\`${field}\` must be a web address.`
);
var coordinate = (field, limit) => z2.number(`\`${field}\` must be a number between -${limit} and ${limit}.`).min(-limit, `\`${field}\` must be a number between -${limit} and ${limit}.`).max(limit, `\`${field}\` must be a number between -${limit} and ${limit}.`);
var MAX_TRIP_PHOTOS = 50;
var MAX_STOPS = 100;
var MAX_ORDERED_VISITS = 1e3;
var MAX_PHOTO_BYTES = 15 * 1024 * 1024;
var PHOTO_TYPES = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp"
};
var day = (field) => z2.iso.date(`\`${field}\` must be a YYYY-MM-DD day.`);
var id = (field) => z2.string(`\`${field}\` is required.`).min(1, `\`${field}\` is required.`).max(64).refine(isStorable, `\`${field}\` ${NOT_STORABLE}`);
var createdAt = z2.string().refine((value) => !Number.isNaN(Date.parse(value))).openapi({ description: "When it was added, ISO 8601" });
var PhotoKeySchema = z2.string("A photo must be the key of an uploaded photo.").regex(
  /^(users\/[0-9a-f-]{36}\/[0-9a-f-]{36}\/original|uploads\/[0-9a-f-]{36}\/[0-9a-f-]{36})\.[a-z]{3,4}$/,
  "A photo must be the key of an uploaded photo."
).openapi({ description: "The key `POST /api/photos/uploads` gave, or a stored photo\u2019s key" });
var PhotoSchema = z2.object({
  key: z2.string(),
  url: z2.string().openapi({
    description: "Reads the photo at most 2048 px on its long side, for at least 45 minutes"
  }),
  originalUrl: z2.string().openapi({
    description: "Reads the photo as it was uploaded, for at least 45 minutes"
  })
}).openapi("Photo");
var storedPhotos = z2.array(z2.string());
var LocationSchema = z2.object({
  address: text("address").openapi({ description: "The address on one line" }),
  city: optionalText("city"),
  state: optionalText("state").openapi({
    description: "The state the geocoder named, for places the map outline leaves out and for the state filter"
  }),
  country: optionalText("country").openapi({
    description: "The country the geocoder named, for the country filter"
  }),
  latitude: coordinate("latitude", 90),
  longitude: coordinate("longitude", 180)
}).openapi("Location");
var TripLocationSchema = LocationSchema.partial().extend({
  address: text("address").optional().openapi({
    description: "The address of the location that an older trip has of its own, on one line. It comes with a latitude and a longitude, or not at all. A new trip has none: its places say where it goes."
  })
}).openapi("TripLocation");
var wholeLocation = (trip) => new Set([trip.address, trip.latitude, trip.longitude].map((part) => part === void 0)).size === 1;
var WHOLE_LOCATION = {
  message: "`address`, `latitude` and `longitude` go together.",
  path: ["address"]
};
var PlaceCategorySchema = z2.enum(["food", "entertainment", "nature", "shopping", "other"], {
  error: "`category` is not one of the known categories."
}).openapi("PlaceCategory");
var RATING_MESSAGE = `\`rating\` must be a half step from 0 to ${MAX_RATING}.`;
var RatingSchema = z2.number(RATING_MESSAGE).multipleOf(0.5, RATING_MESSAGE).min(0, RATING_MESSAGE).max(MAX_RATING, RATING_MESSAGE).openapi({ description: `0.5 to ${MAX_RATING} in half steps, or 0 for none` });
var visitFields = {
  visitedAt: day("visitedAt").openapi({
    description: "The day of the visit",
    example: "2026-09-27"
  }),
  rating: RatingSchema,
  review: optionalText("review"),
  tripId: id("tripId").optional().openapi({
    description: "The user's trip the visit was part of. `visitedAt` must fall in its days."
  })
};
var VisitDraftSchema = z2.object({
  id: id("id").optional().openapi({
    description: "The id of a stored visit, kept on a write. Mimir gives a new visit its id."
  }),
  ...visitFields,
  photos: z2.array(PhotoKeySchema).max(MAX_PHOTOS, `A visit holds at most ${MAX_PHOTOS} photos.`).openapi({ description: "Pictures of the visit, in the order the user put them" })
}).openapi("VisitDraft");
var VisitSchema = z2.object({ id: z2.string(), ...visitFields, photos: z2.array(PhotoSchema) }).openapi("Visit");
var StoredVisitSchema = z2.object({ id: z2.string().min(1), ...visitFields, photos: storedPhotos });
var placeFields = {
  name: text("name").openapi({ description: "The business or place name" }),
  category: PlaceCategorySchema,
  url: webAddress("url").optional().openapi({
    description: "The website, as the user typed it. It can leave out the scheme, and a link to it then opens `https://`",
    example: "katzs.com"
  })
};
var PlaceDraftSchema = LocationSchema.extend({
  ...placeFields,
  visits: z2.array(VisitDraftSchema).min(1, "A place needs at least one visit.").max(MAX_PLACE_VISITS, `A place holds at most ${MAX_PLACE_VISITS} visits.`).refine((visits) => {
    const ids = visits.flatMap((visit) => visit.id === void 0 ? [] : [visit.id]);
    return new Set(ids).size === ids.length;
  }, "Each visit needs its own id.")
}).openapi("PlaceDraft");
var PlaceSchema = LocationSchema.extend({
  id: z2.string(),
  createdAt,
  ...placeFields,
  visits: z2.array(VisitSchema).openapi({ description: "Newest visit first" })
}).openapi("Place");
var StoredPlaceSchema = LocationSchema.extend({
  id: z2.string().min(1),
  createdAt,
  ...placeFields,
  visits: z2.array(StoredVisitSchema).min(1)
});
var PlaceListSchema = z2.array(PlaceSchema).openapi("PlaceList");
var tripFields = {
  name: text("name").openapi({ description: "What the user calls the trip" }),
  startsOn: day("startsOn").openapi({
    description: "The first day of the trip",
    example: "2026-09-25"
  }),
  endsOn: day("endsOn").openapi({
    description: "The last day of the trip, on or after `startsOn`",
    example: "2026-09-28"
  })
};
var visitOrder = z2.array(z2.string()).optional().openapi({
  description: "The ids of the trip\u2019s visits in the order the user put them, for the visits of one day. It can name a visit that has left the trip, and leave out one that joined since."
});
var daysInOrder = (trip) => trip.endsOn >= trip.startsOn;
var DAYS_IN_ORDER = { message: "`endsOn` must be on or after `startsOn`.", path: ["endsOn"] };
var TripDraftSchema = TripLocationSchema.extend({
  ...tripFields,
  photos: z2.array(PhotoKeySchema).max(MAX_TRIP_PHOTOS, `A trip holds at most ${MAX_TRIP_PHOTOS} photos.`).openapi({ description: "Pictures of the trip, in the order the user put them" })
}).refine(daysInOrder, DAYS_IN_ORDER).refine(wholeLocation, WHOLE_LOCATION).openapi("TripDraft");
var TripSchema = TripLocationSchema.extend({
  id: z2.string(),
  createdAt,
  ...tripFields,
  photos: z2.array(PhotoSchema),
  visitOrder
}).openapi("Trip");
var StoredTripSchema = TripLocationSchema.extend({
  id: z2.string().min(1),
  createdAt,
  ...tripFields,
  photos: storedPhotos,
  visitOrder
});
var TripListSchema = z2.array(TripSchema).openapi("TripList", { description: "Newest `startsOn` first" });
var TripOrderSchema = z2.object({
  visitIds: z2.array(id("visitIds")).max(MAX_ORDERED_VISITS, `An order names at most ${MAX_ORDERED_VISITS} visits.`).openapi({ description: "The ids of visits of the trip, first to last" })
}).openapi("TripOrder");
var TripStopSchema = z2.union([
  z2.object({
    placeId: id("placeId").openapi({ description: "A stored place the visit is added to" }),
    visit: VisitDraftSchema
  }),
  z2.object({
    place: PlaceDraftSchema.refine(
      (place) => place.visits.length === 1,
      "A new place on a trip has one visit."
    )
  })
]).openapi("TripStop", {
  description: "A visit to a stored place, or a new place with its one visit. Mimir sets the visit\u2019s `tripId`. A visit with the `id` of one of the place\u2019s visits replaces it."
});
var NewTripSchema = TripDraftSchema.extend({
  stops: z2.array(TripStopSchema).max(MAX_STOPS, `A new trip holds at most ${MAX_STOPS} stops.`).optional()
}).openapi("NewTrip");
var CreatedTripSchema = z2.object({
  trip: TripSchema,
  places: PlaceListSchema.openapi({ description: "The places the stops added or changed" })
}).openapi("CreatedTrip");
var PhotoUploadRequestSchema = z2.object({
  contentType: z2.enum(Object.keys(PHOTO_TYPES), {
    error: "`contentType` must be image/jpeg, image/png or image/webp."
  }),
  size: z2.number("`size` must be a number of bytes.").int("`size` must be a number of bytes.").min(1, "`size` must be a number of bytes.").max(MAX_PHOTO_BYTES, "A photo can be at most 15 MB.").openapi({ description: "The size of the photo in bytes, at most 15 MB" })
}).openapi("PhotoUploadRequest");
var PhotoUploadSchema = z2.object({
  key: z2.string().openapi({ description: "What a draft sends for the photo once it is uploaded" }),
  uploadUrl: z2.string().openapi({
    description: "PUT the photo here within five minutes, with the same `content-type` and exactly `size` bytes"
  })
}).openapi("PhotoUpload");
var VisitScopeSchema = z2.enum(["states", "countries"], { error: "`scope` must be `states` or `countries`." }).openapi({
  description: "The atlas a region is named by. Kept apart because names collide: Georgia is a state and a country."
});
var VisitsSchema = z2.object({
  states: z2.array(z2.string()),
  countries: z2.array(z2.string())
}).openapi("Visits");
var RegionSchema = z2.string().trim().min(1, "`region` is required.").max(MAX_REGION, `\`region\` must be at most ${MAX_REGION} characters.`).refine(isStorable, `\`region\` ${NOT_STORABLE}`);
var SetVisitSchema = z2.object({ visited: z2.boolean("`visited` must be a boolean.") }).openapi("SetVisit");
var FeedIdSchema = z2.string().regex(/^[A-Za-z0-9_-]{1,32}$/, "An id must be 1 to 32 letters, digits, `_` or `-`.");
var SeasonSchema = z2.coerce.number("`season` must be a year.").int("`season` must be a year.").min(2e3, "`season` must be a year.").max(2100, "`season` must be a year.").openapi({ description: "The year the season starts in", example: 2026 });
var WeekSchema = z2.coerce.number("`week` must be a week number.").int("`week` must be a week number.").min(1, "`week` must be a week number.").max(MAX_WEEK, "`week` must be a week number.").openapi({ description: "The week of the regular season, from 1", example: 5 });
var PickSchema = z2.object({
  team: FeedIdSchema,
  line: z2.number("`line` must be a number or null.").min(-MAX_LINE, `\`line\` must be within ${MAX_LINE} points.`).max(MAX_LINE, `\`line\` must be within ${MAX_LINE} points.`).nullable()
});
var WeekPicksSchema = z2.record(FeedIdSchema, PickSchema).refine(
  (picks) => Object.keys(picks).length <= MAX_GAMES,
  `A week holds at most ${MAX_GAMES} picks.`
).openapi("WeekPicks", {
  description: "The pick of each game id: the picked team and its line when it was saved"
});
var SeasonPicksSchema = z2.record(z2.string(), WeekPicksSchema).openapi("SeasonPicks", { description: "The picks of each week with any, by week number" });
var SavePicksSchema = z2.object({ picks: WeekPicksSchema }).openapi("SavePicks");
var MAX_SCORE = 20;
var NumbersModeSchema = z2.enum(["solo", "vsCpu"], "`mode` must be `solo` or `vsCpu`.").openapi({ description: "The mode of the run" });
var SCORE_MESSAGE = `\`score\` must be a whole number from 0 to ${MAX_SCORE}.`;
var ScoreSchema = z2.number(SCORE_MESSAGE).int(SCORE_MESSAGE).min(0, SCORE_MESSAGE).max(MAX_SCORE, SCORE_MESSAGE);
var NumbersResultSchema = z2.object({
  seed: z2.string("`seed` must be 1 to 32 lower-case letters and digits.").regex(/^[a-z0-9]{1,32}$/, "`seed` must be 1 to 32 lower-case letters and digits."),
  score: ScoreSchema,
  mode: NumbersModeSchema,
  beatCpu: z2.boolean("`beatCpu` must be true or false.").optional().openapi({
    description: "Whether a vs CPU run ended with more slots filled than the CPU, for the share of wins. A solo run ignores it."
  })
}).openapi("NumbersResult", {
  description: "One finished run: a bust, a win, or a reset after the first placement"
});
var ScoreCountsSchema = z2.array(z2.number().int().min(0)).length(MAX_SCORE + 1).openapi({ description: "How many runs ended on each score, from 0 to 20" });
var StoredNumbersModeSchema = z2.object({
  scores: ScoreCountsSchema,
  cpu: z2.object({ played: z2.number().int().min(0), beat: z2.number().int().min(0) }).optional().openapi({
    description: "Vs CPU only: the runs that came with `beatCpu`, from 2026-11-16, and the runs of those that beat the CPU"
  }),
  seeds: z2.array(z2.string()).optional().openapi({
    description: "The seed of each counted run, from 2026-11-18. A later run of one of these seeds is a replay, and counts nowhere."
  })
});
var StoredNumbersSchema = z2.object({ solo: StoredNumbersModeSchema, vsCpu: StoredNumbersModeSchema }).openapi("StoredNumbers", { description: "The results of the numbers app, by mode" });
var NumbersModeStatsSchema = z2.object({
  played: z2.number().int().openapi({ description: "The counted runs" }),
  wins: z2.number().int().openapi({ description: "The runs that filled all 20 slots" }),
  best: z2.number().int().nullable().openapi({ description: "The highest score, or none" }),
  average: z2.number().nullable().openapi({ description: "The mean score, or none" }),
  scores: ScoreCountsSchema,
  winRate: z2.number().nullable().openapi({
    description: "Vs CPU only: the share, from 0 to 1, of the runs that beat the CPU, of the runs since Mimir counts the outcome (2026-11-16). None for solo, and none before the first such run."
  })
}).openapi("NumbersModeStats");
var NumbersStatsSchema = z2.object({ solo: NumbersModeStatsSchema, vsCpu: NumbersModeStatsSchema }).openapi("NumbersStats", { description: "The stats of each mode" });
var MAX_RECORDS = 5e3;
var MAX_FOLDERS = 200;
var MAX_TRACKS = 500;
var MAX_GENRES = 30;
var MAX_DISCS = 200;
var MAX_PRICE = 1e6;
var uuid = (field) => z2.uuid(`\`${field}\` must be an id.`);
var count = (field, min, max) => z2.number(`\`${field}\` must be a whole number from ${min} to ${max}.`).int(`\`${field}\` must be a whole number from ${min} to ${max}.`).min(min, `\`${field}\` must be a whole number from ${min} to ${max}.`).max(max, `\`${field}\` must be a whole number from ${min} to ${max}.`);
var GradeSchema = z2.enum(["M", "NM", "VG+", "VG", "G+", "G", "F", "P"], {
  error: "A condition must be M, NM, VG+, VG, G+, G, F or P."
}).openapi("VinylGrade", {
  description: "The Goldmine scale: mint, near mint, very good plus, very good, good plus, good, fair, poor"
});
var archiveCovers = [
  z2.object({ kind: z2.literal("release"), id: uuid("cover.id") }),
  z2.object({ kind: z2.literal("release-group"), id: uuid("cover.id") })
];
var COVER = {
  description: "The front cover: of a MusicBrainz release or release group in the Cover Art Archive, or a photo. A record without one has a plain sleeve."
};
var CoverDraftSchema = z2.discriminatedUnion(
  "kind",
  [...archiveCovers, z2.object({ kind: z2.literal("photo"), key: PhotoKeySchema })],
  { error: "`cover` must be a release, a release group or a photo." }
).openapi("VinylCoverDraft", COVER);
var CoverSchema = z2.discriminatedUnion("kind", [
  ...archiveCovers,
  PhotoSchema.extend({ kind: z2.literal("photo") }).openapi("VinylPhotoCover")
]).openapi("VinylCover", COVER);
var StoredCoverSchema = z2.discriminatedUnion("kind", [
  ...archiveCovers,
  z2.object({ kind: z2.literal("photo"), key: z2.string() })
]);
var TrackSchema = z2.object({
  position: text("position").openapi({ description: "The side and number", example: "A1" }),
  title: text("title"),
  seconds: count("seconds", 0, 86400).optional()
}).openapi("VinylTrack");
var recordFields = {
  title: text("title"),
  artist: text("artist").openapi({ description: "The artists as the sleeve credits them" }),
  artistSort: optionalText("artistSort").openapi({
    description: "The artists as a list sorts them",
    example: "Beatles, The"
  }),
  year: count("year", 1800, 2100).optional().openapi({
    description: "The year the album first came out"
  }),
  releasedOn: z2.string().regex(
    /^\d{4}(-\d{2}(-\d{2})?)?$/,
    "`releasedOn` must be a year, a year and month, or a YYYY-MM-DD day."
  ).optional().openapi({
    description: "When this pressing came out, as much of the date as is known",
    example: "1977-02"
  }),
  country: optionalText("country").openapi({
    description: "Where this pressing came out, by its MusicBrainz code: `US`, or `XE` for Europe"
  }),
  label: optionalText("label"),
  catalogNumber: optionalText("catalogNumber").openapi({
    description: "The number on the spine",
    example: "BSK 3010"
  }),
  barcode: optionalText("barcode"),
  format: z2.enum(["12-inch", "10-inch", "7-inch", "other"], {
    error: "`format` must be `12-inch`, `10-inch`, `7-inch` or `other`."
  }).optional().openapi({ description: "The size of the disc, where it is known" }),
  discs: count("discs", 1, MAX_DISCS).optional(),
  genres: z2.array(text("genres")).max(MAX_GENRES, `A record holds at most ${MAX_GENRES} genres.`),
  releaseId: uuid("releaseId").optional().openapi({
    description: "The MusicBrainz release it was added from. A record typed by hand has none."
  }),
  releaseGroupId: uuid("releaseGroupId").optional().openapi({
    description: "The MusicBrainz release group of the release: the album of all its pressings"
  }),
  mediaCondition: GradeSchema.optional(),
  sleeveCondition: GradeSchema.optional(),
  purchasedOn: day("purchasedOn").optional(),
  price: z2.object({
    amount: z2.number(`\`amount\` must be a number from 0 to ${MAX_PRICE}.`).min(0, `\`amount\` must be a number from 0 to ${MAX_PRICE}.`).max(MAX_PRICE, `\`amount\` must be a number from 0 to ${MAX_PRICE}.`),
    currency: z2.string("`currency` must be an ISO 4217 code.").regex(/^[A-Z]{3}$/, "`currency` must be an ISO 4217 code.").openapi({ example: "USD" })
  }).optional().openapi({ description: "What the user paid" }),
  store: optionalText("store").openapi({ description: "Where the user bought it" }),
  rating: RatingSchema,
  notes: optionalText("notes")
};
var tracks = z2.array(TrackSchema).max(MAX_TRACKS, `A record holds at most ${MAX_TRACKS} tracks.`).openapi({ description: "In the order of the sides" });
var VinylDraftSchema = z2.object({
  ...recordFields,
  tracks,
  cover: CoverDraftSchema.optional(),
  photos: z2.array(PhotoKeySchema).max(MAX_PHOTOS, `A record holds at most ${MAX_PHOTOS} photos.`).openapi({
    description: "Pictures of the user\u2019s copy, in the order they put them. Apart from `cover`"
  })
}).openapi("VinylRecordDraft");
var NewVinylRecordSchema = VinylDraftSchema.extend({
  folderId: uuid("folderId").optional().openapi({ description: "The folder it goes in" })
}).openapi("NewVinylRecord");
var VinylSummarySchema = z2.object({
  id: z2.string(),
  createdAt,
  folderId: z2.string().optional().openapi({ description: "The folder it is in, if any" }),
  ...recordFields,
  cover: CoverSchema.optional(),
  photos: z2.array(PhotoSchema)
}).openapi("VinylRecordSummary", { description: "A record without its tracks" });
var VinylListSchema = z2.array(VinylSummarySchema).openapi("VinylRecordList", { description: "Newest added first" });
var VinylRecordSchema = VinylSummarySchema.extend({ tracks }).openapi("VinylRecord", {
  description: "A record with its tracks"
});
var StoredVinylSummarySchema = z2.object({
  ...recordFields,
  cover: StoredCoverSchema.optional(),
  photos: storedPhotos
});
var StoredVinylRecordSchema = StoredVinylSummarySchema.extend({ tracks });
var recordIds = (field) => z2.array(uuid(field)).max(MAX_RECORDS, `\`${field}\` names at most ${MAX_RECORDS} records.`).openapi({ description: "Records of yours. An id that names none is left out." });
var MoveVinylSchema = z2.object({
  ids: recordIds("ids"),
  folderId: uuid("folderId").nullable().openapi({ description: "`null` for no folder" })
}).openapi("MoveVinylRecords");
var RemoveVinylSchema = z2.object({ ids: recordIds("ids") }).openapi("RemoveVinylRecords");
var MAX_FOLDER_NAME = 100;
var FolderDraftSchema = z2.object({
  name: text("name").max(
    MAX_FOLDER_NAME,
    `\`name\` must be at most ${MAX_FOLDER_NAME} characters.`
  )
}).openapi("VinylFolderDraft");
var NewFolderSchema = FolderDraftSchema.extend({
  recordIds: recordIds("recordIds").optional().openapi({
    description: "Records that move into the new folder. An id that names none is left out."
  })
}).openapi("NewVinylFolder");
var FolderSchema = z2.object({ id: z2.string(), name: z2.string() }).openapi("VinylFolder");
var FolderListSchema = z2.array(FolderSchema).openapi("VinylFolderList", { description: "In the order the user put them" });
var FolderOrderSchema = z2.object({
  ids: z2.array(uuid("ids")).max(MAX_FOLDERS, `An order names at most ${MAX_FOLDERS} folders.`).openapi({ description: "The ids of your folders, first to last" })
}).openapi("VinylFolderOrder");
var AccountDataSchema = z2.object({
  places: PlaceListSchema,
  visits: VisitsSchema,
  trips: TripListSchema,
  predictions: z2.record(z2.string(), SeasonPicksSchema).openapi({
    description: "The NFL picks, by season"
  }),
  numbers: StoredNumbersSchema,
  vinyl: z2.object({ folders: FolderListSchema, records: z2.array(VinylRecordSchema) })
}).openapi("AccountData");

// src/handlers/numbers.ts
function emptyMode() {
  return { scores: Array.from({ length: MAX_SCORE + 1 }, () => 0) };
}
function stored(document) {
  const modes = isRecord(document) ? document : {};
  const read = (mode) => {
    const parsed = StoredNumbersModeSchema.safeParse(modes[mode]);
    return parsed.success ? parsed.data : emptyMode();
  };
  return { solo: read("solo"), vsCpu: read("vsCpu") };
}
function modeStats(mode) {
  const played = mode.scores.reduce((sum, count2) => sum + count2, 0);
  const total = mode.scores.reduce((sum, count2, score) => sum + count2 * score, 0);
  const best = mode.scores.findLastIndex((count2) => count2 > 0);
  return {
    played,
    wins: mode.scores[MAX_SCORE] ?? 0,
    best: best === -1 ? null : best,
    average: played === 0 ? null : total / played,
    scores: mode.scores,
    winRate: mode.cpu?.played ? mode.cpu.beat / mode.cpu.played : null
  };
}
function stats(numbers) {
  return { solo: modeStats(numbers.solo), vsCpu: modeStats(numbers.vsCpu) };
}
async function readNumbersStats(userId) {
  return stats(stored(await readDocument(userId, "numbers")));
}
async function listNumbers(userId) {
  return stored(await readDocument(userId, "numbers"));
}
async function recordNumbersResult(userId, result) {
  return changeDocument(userId, "numbers", (document) => {
    const numbers = stored(document);
    const mode = numbers[result.mode];
    if (mode.seeds?.includes(result.seed)) return { result: stats(numbers) };
    const scores = mode.scores.map((count2, score) => score === result.score ? count2 + 1 : count2);
    const seeds = [...mode.seeds ?? [], result.seed];
    const cpu = result.mode === "vsCpu" && result.beatCpu !== void 0 ? {
      played: (mode.cpu?.played ?? 0) + 1,
      beat: (mode.cpu?.beat ?? 0) + (result.beatCpu ? 1 : 0)
    } : mode.cpu;
    const next = { ...numbers, [result.mode]: { scores, ...cpu && { cpu }, seeds } };
    return { result: stats(next), value: next };
  });
}

// src/handlers/places.ts
import { randomUUID as randomUUID2 } from "crypto";

// src/lib/storage.ts
import { randomUUID } from "crypto";
import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  NoSuchKey,
  NotFound,
  PutObjectCommand,
  S3Client
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { HTTPException as HTTPException2 } from "grid";
import sharp from "sharp";

// src/lib/each-at-once.ts
async function eachAtOnce(limit, items, task) {
  const queue = [...items];
  const worker = async () => {
    for (let item = queue.shift(); item !== void 0; item = queue.shift()) await task(item);
  };
  await Promise.all(Array.from({ length: Math.min(limit, queue.length) }, worker)).finally(() => {
    queue.length = 0;
  });
}

// src/lib/storage.ts
var UPLOAD_SECONDS = 5 * 60;
var READ_SECONDS = 60 * 60;
var SIGNING_WINDOW_MS = 15 * 60 * 1e3;
var VIEW_SIZE = 2048;
var VIEW_QUALITY = 80;
var MAX_INPUT_PIXELS = 51e6;
var RESIZES_AT_ONCE = 2;
var DELETES_AT_ONCE = 10;
var TIMEOUTS = { connectionTimeout: 3e3, socketTimeout: 1e4 };
var cached = null;
function configuredBucket() {
  if (cached) return cached;
  const { SPACES_KEY, SPACES_SECRET, SPACES_REGION, SPACES_BUCKET, SPACES_ENDPOINT } = environment();
  if (!SPACES_KEY || !SPACES_SECRET || !SPACES_REGION || !SPACES_BUCKET || !SPACES_ENDPOINT) {
    return null;
  }
  const endpoint = new URL(SPACES_ENDPOINT);
  const bucketHost = `${SPACES_BUCKET}.`;
  if (endpoint.hostname.startsWith(bucketHost)) {
    endpoint.hostname = endpoint.hostname.slice(bucketHost.length);
  }
  cached = {
    client: new S3Client({
      region: SPACES_REGION,
      endpoint: endpoint.origin,
      credentials: { accessKeyId: SPACES_KEY, secretAccessKey: SPACES_SECRET },
      // Checksums only where S3 requires them. The default adds one to every
      // upload URL, which a browser's plain PUT can't satisfy.
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
      requestHandler: TIMEOUTS
    }),
    name: SPACES_BUCKET
  };
  return cached;
}
function bucket() {
  const configured = configuredBucket();
  if (!configured) throw new HTTPException2(503, { message: "Photos are unavailable" });
  return configured;
}
var SAVED = "users/";
var UPLOADS = "uploads/";
var UPLOAD_KEY = /^uploads\/([^/]+)\/([^/]+)\.([a-z0-9]+)$/;
var SAVED_KEY = /^(users\/[^/]+\/[^/]+\/)original\.[a-z0-9]+$/;
function userPrefix(userId) {
  return `${SAVED}${userId}/`;
}
function newUploadKey(userId, extension) {
  return `${UPLOADS}${userId}/${randomUUID()}.${extension}`;
}
function isUpload(key) {
  return key.startsWith(UPLOADS);
}
function savedKey(key) {
  const upload = UPLOAD_KEY.exec(key);
  return upload ? `${SAVED}${upload[1]}/${upload[2]}/original.${upload[3]}` : key;
}
function viewKey(key) {
  const saved = SAVED_KEY.exec(key);
  return saved ? `${saved[1]}view.webp` : void 0;
}
function isOwnPhoto(userId, key) {
  return savedKey(key).startsWith(userPrefix(userId));
}
function uploadUrl(key, contentType, size) {
  const { client, name } = bucket();
  return getSignedUrl(
    client,
    new PutObjectCommand({ Bucket: name, Key: key, ContentType: contentType, ContentLength: size }),
    { expiresIn: UPLOAD_SECONDS, signableHeaders: /* @__PURE__ */ new Set(["content-type"]) }
  );
}
function photoUrl(key) {
  const { client, name } = bucket();
  const signingDate = new Date(Math.floor(Date.now() / SIGNING_WINDOW_MS) * SIGNING_WINDOW_MS);
  return getSignedUrl(client, new GetObjectCommand({ Bucket: name, Key: key }), {
    expiresIn: READ_SECONDS,
    signingDate
  });
}
async function keepPhoto(key) {
  const { client, name } = bucket();
  const saved = savedKey(key);
  const copy = (to) => client.send(
    new CopyObjectCommand({ Bucket: name, CopySource: `${name}/${encodeURI(key)}`, Key: to })
  );
  try {
    await Promise.all([copy(saved), copy(viewKey(saved))]);
  } catch (err) {
    if (err instanceof NoSuchKey) return false;
    throw err;
  }
  queueResize(saved);
  return true;
}
function createSemaphore(limit) {
  let active = 0;
  const waiting = [];
  return {
    async acquire() {
      if (active < limit) {
        active++;
        return;
      }
      await new Promise((resolve) => waiting.push(resolve));
    },
    release() {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
}
var resizing = createSemaphore(RESIZES_AT_ONCE);
var resizes = /* @__PURE__ */ new Set();
function queueResize(saved) {
  const resize = resizeView(saved).catch((err) => {
    logger().warn({ err, key: saved }, "photo resize failed, the original stands in");
  }).finally(() => resizes.delete(resize));
  resizes.add(resize);
}
async function resizesDone() {
  await Promise.all(resizes);
}
async function resizeView(saved) {
  const { client, name } = bucket();
  const view = viewKey(saved);
  await resizing.acquire();
  try {
    const object = await client.send(new GetObjectCommand({ Bucket: name, Key: saved }));
    const original = await object.Body.transformToByteArray();
    const resized = await sharp(original, { limitInputPixels: MAX_INPUT_PIXELS }).rotate().resize({ width: VIEW_SIZE, height: VIEW_SIZE, fit: "inside", withoutEnlargement: true }).keepIccProfile().webp({ quality: VIEW_QUALITY }).toBuffer();
    await client.send(
      new PutObjectCommand({ Bucket: name, Key: view, Body: resized, ContentType: "image/webp" })
    );
    await client.send(new HeadObjectCommand({ Bucket: name, Key: saved }));
  } catch (err) {
    if (err instanceof NoSuchKey) return;
    if (!(err instanceof NotFound)) throw err;
    await client.send(new DeleteObjectCommand({ Bucket: name, Key: view }));
  } finally {
    resizing.release();
  }
}
function deletePhotos(keys) {
  return deleteObjects(
    [...keys].flatMap((key) => {
      const view = viewKey(key);
      return view ? [key, view] : [key];
    })
  );
}
async function deleteObjects(keys) {
  const configured = configuredBucket();
  if (!configured) return;
  const { client, name } = configured;
  await eachAtOnce(
    DELETES_AT_ONCE,
    keys,
    (key) => client.send(new DeleteObjectCommand({ Bucket: name, Key: key }))
  );
}
async function deleteUserPhotos(userId) {
  const configured = configuredBucket();
  if (!configured) return;
  const { client, name } = configured;
  for (const prefix of [userPrefix(userId), `${UPLOADS}${userId}/`]) {
    let token;
    do {
      const page = await client.send(
        new ListObjectsV2Command({ Bucket: name, Prefix: prefix, ContinuationToken: token })
      );
      await deleteObjects((page.Contents ?? []).flatMap((object) => object.Key ?? []));
      token = page.IsTruncated ? page.NextContinuationToken : void 0;
    } while (token);
  }
}

// src/handlers/photos.ts
var KEEPS_AT_ONCE = 10;
function photoMissing() {
  return new DataError("photo-missing", "A photo is no longer available. Remove it and save again.");
}
async function keepUploads(userId, photos, readHeld) {
  if (photos.some((photo) => !isOwnPhoto(userId, photo))) {
    throw new DataError("photo-not-yours", "A photo is not one you uploaded");
  }
  const uploads = new Set(photos.filter(isUpload));
  if (uploads.size === 0) return uploads;
  const held = await readHeld();
  const added = [...uploads].filter((key) => !held.has(savedKey(key)));
  await eachAtOnce(KEEPS_AT_ONCE, added, async (key) => {
    if (!await keepPhoto(key)) throw photoMissing();
  });
  return new Set(added.map(savedKey));
}
function checkKept(photos, held, kept) {
  for (const photo of photos) if (!held.has(photo) && !kept.has(photo)) throw photoMissing();
}
async function deleteUnused(userId, before, after) {
  const unused = [...before].filter((key) => !after.has(key));
  if (unused.length === 0) return;
  await deletePhotos(unused).catch((err) => {
    logger().error({ err, userId, keys: unused }, "photo delete failed");
  });
}
async function presentPhoto(photo) {
  return {
    key: photo,
    url: await photoUrl(viewKey(photo) ?? photo),
    originalUrl: await photoUrl(photo)
  };
}
function presentPhotos(photos) {
  return Promise.all(photos.map(presentPhoto));
}

// src/handlers/travel.ts
function records(document) {
  return Array.isArray(document) ? document : [];
}
function hasId(record, id2) {
  return isRecord(record) && record.id === id2;
}
function readPlace(record) {
  const parsed = StoredPlaceSchema.safeParse(record);
  return parsed.success ? parsed.data : void 0;
}
function readTrip(record) {
  const parsed = StoredTripSchema.safeParse(record);
  return parsed.success ? parsed.data : void 0;
}
function findPlace(places, id2) {
  return readPlace(places.find((record) => hasId(record, id2)));
}
function findTrip(trips, id2) {
  return readTrip(trips.find((record) => hasId(record, id2)));
}
function photoKeys(places, trips) {
  const keys = /* @__PURE__ */ new Set();
  for (const place of places.map(readPlace)) {
    for (const visit of place?.visits ?? []) for (const photo of visit.photos) keys.add(photo);
  }
  for (const trip of trips.map(readTrip)) for (const photo of trip?.photos ?? []) keys.add(photo);
  return keys;
}
function replaceKeys(value, keys) {
  if (typeof value === "string") return keys.get(value) ?? value;
  if (Array.isArray(value)) return value.map((item) => replaceKeys(item, keys));
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([name, item]) => [name, replaceKeys(item, keys)])
    );
  }
  return value;
}
async function heldPhotos(userId) {
  const [places, trips] = await Promise.all([
    readDocument(userId, "places"),
    readDocument(userId, "trips")
  ]);
  return photoKeys(records(places), records(trips));
}
async function changeTravel(userId, photos, change) {
  const kept = await keepUploads(userId, photos, () => heldPhotos(userId));
  let held = /* @__PURE__ */ new Set();
  let stored2 = /* @__PURE__ */ new Set();
  const result = await changeDocuments(
    userId,
    ["places", "trips"],
    async ([placesDoc, tripsDoc]) => {
      const places = records(placesDoc);
      const trips = records(tripsDoc);
      const changed = await change(places, trips);
      held = photoKeys(places, trips);
      const drafted = photoKeys(changed.places ?? places, changed.trips ?? trips);
      const saved = new Map([...drafted].map((key) => [key, savedKey(key)]));
      stored2 = new Set(saved.values());
      checkKept(stored2, held, kept);
      return {
        result: replaceKeys(changed.result, saved),
        values: [replaceKeys(changed.places, saved), replaceKeys(changed.trips, saved)]
      };
    }
  );
  await deleteUnused(userId, held, stored2);
  return result;
}
function onTrip(day2, trip) {
  return day2 >= trip.startsOn && day2 <= trip.endsOn;
}
function checkVisitsOnTrips(visits, trips) {
  for (const visit of visits) {
    if (visit.tripId === void 0) continue;
    const trip = findTrip(trips, visit.tripId);
    if (trip === void 0 || !onTrip(visit.visitedAt, trip)) {
      throw new DataError("visit-outside-trip", "A visit falls outside the days of its trip");
    }
  }
}
async function presentPlace(place) {
  return {
    ...place,
    visits: await Promise.all(
      place.visits.map(async (visit) => ({ ...visit, photos: await presentPhotos(visit.photos) }))
    )
  };
}
async function presentTrip(trip) {
  return { ...trip, photos: await presentPhotos(trip.photos) };
}

// src/handlers/places.ts
var MAX_PLACES = 1e3;
function tooManyPlaces() {
  return new DataError(
    "too-many-places",
    `You can keep up to ${MAX_PLACES.toLocaleString("en-US")} places`
  );
}
function noPlace() {
  return new DataError("place-not-found", "No place with that id");
}
function lastVisit(place) {
  return place.visits[0]?.visitedAt ?? "";
}
function newestFirst(visits) {
  return visits.sort((a, b) => b.visitedAt.localeCompare(a.visitedAt));
}
function storedVisits(draft) {
  return newestFirst(draft.visits.map((visit) => ({ ...visit, id: visit.id ?? randomUUID2() })));
}
function draftPhotos(draft) {
  return draft.visits.flatMap((visit) => visit.photos);
}
async function storedPlaces(userId, q) {
  const places = [];
  for (const record of records(await readDocument(userId, "places", q))) {
    const place = readPlace(record);
    if (place !== void 0) places.push(place);
  }
  return places.sort((a, b) => lastVisit(b).localeCompare(lastVisit(a)));
}
async function listPlaces(userId) {
  return Promise.all((await storedPlaces(userId)).map(presentPlace));
}
async function addPlace(userId, draft) {
  const place = await changeTravel(userId, draftPhotos(draft), (places, trips) => {
    checkVisitsOnTrips(draft.visits, trips);
    if (places.length >= MAX_PLACES) throw tooManyPlaces();
    const added = {
      ...draft,
      id: randomUUID2(),
      createdAt: (/* @__PURE__ */ new Date()).toISOString(),
      visits: storedVisits(draft)
    };
    return { result: added, places: [added, ...places] };
  });
  return presentPlace(place);
}
async function updatePlace(userId, id2, draft) {
  const place = await changeTravel(userId, draftPhotos(draft), (places, trips) => {
    checkVisitsOnTrips(draft.visits, trips);
    const held = findPlace(places, id2);
    if (held === void 0) throw noPlace();
    const updated = {
      ...draft,
      id: id2,
      createdAt: held.createdAt,
      visits: storedVisits(draft)
    };
    return {
      result: updated,
      places: places.map((record) => hasId(record, id2) ? updated : record)
    };
  });
  return presentPlace(place);
}
function removePlace(userId, id2) {
  return changeTravel(userId, [], (places) => {
    const kept = places.filter((record) => !hasId(record, id2));
    if (kept.length === places.length) throw noPlace();
    return { result: void 0, places: kept };
  });
}

// src/handlers/predictions.ts
function predictions(document) {
  return isRecord(document) ? document : {};
}
function readSeason(season) {
  if (!isRecord(season)) return {};
  const weeks = {};
  for (const [week, picks] of Object.entries(season)) {
    const parsed = WeekPicksSchema.safeParse(picks);
    if (parsed.success) weeks[week] = parsed.data;
  }
  return weeks;
}
async function listPicks(userId, season) {
  return readSeason(predictions(await readDocument(userId, "predictions"))[season]);
}
async function listAllPicks(userId) {
  const stored2 = predictions(await readDocument(userId, "predictions"));
  return Object.fromEntries(
    Object.entries(stored2).map(([season, weeks]) => [season, readSeason(weeks)])
  );
}
async function savePicks(userId, season, week, picks) {
  if (Object.keys(picks).length === 0) {
    await deletePicks(userId, season, week);
    return picks;
  }
  return changeDocument(userId, "predictions", (document) => {
    const stored2 = predictions(document);
    const weeks = isRecord(stored2[season]) ? stored2[season] : {};
    const next = { ...stored2, [season]: { ...weeks, [week]: picks } };
    return { result: picks, value: next };
  });
}
function deletePicks(userId, season, week) {
  return changeDocument(userId, "predictions", (document) => {
    const stored2 = predictions(document);
    if (!isRecord(stored2[season]) || !(week in stored2[season])) return { result: void 0 };
    const { [week]: _removed, ...weeks } = stored2[season];
    return { result: void 0, value: { ...stored2, [season]: weeks } };
  });
}

// src/handlers/trips.ts
import { randomUUID as randomUUID3 } from "crypto";
var MAX_TRIPS = 1e3;
function noTrip() {
  return new DataError("trip-not-found", "No trip with that id");
}
function stopVisit(stop) {
  return "placeId" in stop ? stop.visit : stop.place.visits[0];
}
async function listTrips(userId) {
  const trips = [];
  for (const record of records(await readDocument(userId, "trips"))) {
    const trip = readTrip(record);
    if (trip !== void 0) trips.push(trip);
  }
  trips.sort(
    (a, b) => b.startsOn.localeCompare(a.startsOn) || b.createdAt.localeCompare(a.createdAt)
  );
  return Promise.all(trips.map(presentTrip));
}
async function createTrip(userId, { stops = [], ...draft }) {
  const photos = [...draft.photos, ...stops.flatMap((stop) => stopVisit(stop)?.photos ?? [])];
  const created = await changeTravel(userId, photos, (places, trips) => {
    if (trips.length >= MAX_TRIPS) {
      throw new DataError(
        "too-many-trips",
        `You can keep up to ${MAX_TRIPS.toLocaleString("en-US")} trips`
      );
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const visitOrder2 = [];
    const trip = { ...draft, id: randomUUID3(), createdAt: now, visitOrder: visitOrder2 };
    const added = [];
    const changed = /* @__PURE__ */ new Map();
    for (const stop of stops) {
      const visit = stopVisit(stop);
      if (visit === void 0) continue;
      if (!onTrip(visit.visitedAt, trip)) {
        throw new DataError("visit-outside-trip", "A stop falls outside the days of the trip");
      }
      const stored2 = { ...visit, id: visit.id ?? randomUUID3(), tripId: trip.id };
      visitOrder2.push(stored2.id);
      if (!("placeId" in stop)) {
        added.push({ ...stop.place, id: randomUUID3(), createdAt: now, visits: [stored2] });
        continue;
      }
      const held = changed.get(stop.placeId) ?? findPlace(places, stop.placeId);
      if (held === void 0) {
        throw new DataError("stop-place-not-found", "A stop names a place you don\u2019t keep");
      }
      const visits = newestFirst([...held.visits.filter((kept) => kept.id !== stored2.id), stored2]);
      if (visits.length > MAX_PLACE_VISITS) {
        throw new DataError("too-many-visits", `A place holds at most ${MAX_PLACE_VISITS} visits`);
      }
      changed.set(held.id, { ...held, visits });
    }
    if (places.length + added.length > MAX_PLACES) throw tooManyPlaces();
    return {
      result: { trip, places: [...added, ...changed.values()] },
      places: stops.length === 0 ? void 0 : [
        ...added,
        ...places.map((record) => {
          const place = readPlace(record);
          return (place && changed.get(place.id)) ?? record;
        })
      ],
      trips: [trip, ...trips]
    };
  });
  return {
    trip: await presentTrip(created.trip),
    places: await Promise.all(created.places.map(presentPlace))
  };
}
async function updateTrip(userId, id2, draft) {
  const trip = await changeTravel(userId, draft.photos, (places, trips) => {
    const held = findTrip(trips, id2);
    if (held === void 0) throw noTrip();
    const visits = places.flatMap((record) => readPlace(record)?.visits ?? []);
    if (visits.some((visit) => visit.tripId === id2 && !onTrip(visit.visitedAt, draft))) {
      throw new DataError(
        "trip-days-exclude-visits",
        "The new days would leave out a visit of the trip"
      );
    }
    const updated = {
      ...draft,
      id: id2,
      createdAt: held.createdAt,
      visitOrder: held.visitOrder
    };
    return {
      result: updated,
      trips: trips.map((record) => hasId(record, id2) ? updated : record)
    };
  });
  return presentTrip(trip);
}
async function orderTrip(userId, id2, visitIds) {
  const trip = await changeTravel(userId, [], (places, trips) => {
    const held = findTrip(trips, id2);
    if (held === void 0) throw noTrip();
    const onIt = new Set(
      places.flatMap((record) => readPlace(record)?.visits ?? []).filter((visit) => visit.tripId === id2).map((visit) => visit.id)
    );
    const ordered = {
      ...held,
      visitOrder: [...new Set(visitIds)].filter((visitId) => onIt.has(visitId))
    };
    return {
      result: ordered,
      trips: trips.map((record) => hasId(record, id2) ? ordered : record)
    };
  });
  return presentTrip(trip);
}
function removeTrip(userId, id2) {
  return changeTravel(userId, [], (places, trips) => {
    const kept = trips.filter((record) => !hasId(record, id2));
    if (kept.length === trips.length) throw noTrip();
    return {
      result: void 0,
      places: places.map((record) => {
        const place = readPlace(record);
        if (!place?.visits.some((visit) => visit.tripId === id2)) return record;
        return {
          ...place,
          visits: place.visits.map(
            ({ tripId, ...visit }) => tripId === id2 ? visit : { ...visit, tripId }
          )
        };
      }),
      trips: kept
    };
  });
}

// src/handlers/vinyl.ts
import { sql as sql2 } from "saga";
function noRecord() {
  return new DataError("record-not-found", "No record with that id");
}
function noFolder() {
  return new DataError("folder-not-found", "No folder with that id");
}
async function heldPhotos2(userId, q = db) {
  const rows = await q.many(sql2`
		SELECT value -> 'cover' ->> 'key' AS key FROM vinyl_records
		WHERE user_id = ${userId} AND value -> 'cover' ? 'key'
		UNION
		SELECT jsonb_array_elements_text(value -> 'photos') FROM vinyl_records
		WHERE user_id = ${userId}
	`);
  return new Set(rows.map((row) => row.key));
}
function changeVinyl(userId, change) {
  return db.tx(async (tx) => {
    await tx.exec(
      sql2`SELECT pg_advisory_xact_lock(hashtextextended(${userId}::text || ':vinyl', 0))`
    );
    return change(tx);
  });
}
async function changePhotos(userId, photos, change) {
  const kept = await keepUploads(userId, photos, () => heldPhotos2(userId));
  const { result, before, after } = await changeVinyl(userId, async (tx) => {
    const before2 = await heldPhotos2(userId, tx);
    checkKept(photos.map(savedKey), before2, kept);
    const result2 = await change(tx);
    return { result: result2, before: before2, after: await heldPhotos2(userId, tx) };
  });
  await deleteUnused(userId, before, after);
  return result;
}
async function checkFolder(userId, id2, tx) {
  const folder = await tx.first(
    sql2`SELECT id FROM vinyl_folders WHERE user_id = ${userId} AND id = ${id2}`
  );
  if (folder === null) throw noFolder();
}
function draftPhotos2({ cover, photos }) {
  return cover?.kind === "photo" ? [cover.key, ...photos] : photos;
}
function storedValue(draft) {
  const { cover } = draft;
  return {
    ...draft,
    cover: cover?.kind === "photo" ? { ...cover, key: savedKey(cover.key) } : cover,
    photos: draft.photos.map(savedKey)
  };
}
async function present(row, { cover, photos, ...fields }) {
  return {
    ...fields,
    id: row.id,
    createdAt: row.created_at,
    folderId: row.folder_id ?? void 0,
    cover: cover?.kind === "photo" ? { kind: cover.kind, ...await presentPhoto(cover.key) } : cover,
    photos: await presentPhotos(photos)
  };
}
async function listRecords(userId) {
  const rows = await db.many(sql2`
		SELECT id, folder_id, value - 'tracks' AS value, created_at FROM vinyl_records
		WHERE user_id = ${userId} ORDER BY created_at DESC, id
	`);
  return Promise.all(
    rows.flatMap((row) => {
      const { data } = StoredVinylSummarySchema.safeParse(row.value);
      return data === void 0 ? [] : present(row, data);
    })
  );
}
async function exportRecords(userId) {
  const rows = await db.many(sql2`
		SELECT id, folder_id, value, created_at FROM vinyl_records
		WHERE user_id = ${userId} ORDER BY created_at DESC, id
	`);
  return Promise.all(
    rows.flatMap((row) => {
      const { data } = StoredVinylRecordSchema.safeParse(row.value);
      return data === void 0 ? [] : present(row, data);
    })
  );
}
async function readRecord(userId, id2) {
  const row = await db.first(sql2`
		SELECT id, folder_id, value, created_at FROM vinyl_records
		WHERE user_id = ${userId} AND id = ${id2}
	`);
  const { data } = StoredVinylRecordSchema.safeParse(row?.value);
  if (row === null || data === void 0) throw noRecord();
  return present(row, data);
}
async function addRecord(userId, { folderId, ...draft }) {
  const value = storedValue(draft);
  const row = await changePhotos(userId, draftPhotos2(draft), async (tx) => {
    if (folderId !== void 0) await checkFolder(userId, folderId, tx);
    const held = await tx.val(
      sql2`SELECT count(*)::int FROM vinyl_records WHERE user_id = ${userId}`
    );
    if (held >= MAX_RECORDS) {
      throw new DataError(
        "too-many-records",
        `You can keep up to ${MAX_RECORDS.toLocaleString("en-US")} records`
      );
    }
    return tx.one(sql2`
			INSERT INTO vinyl_records (user_id, folder_id, value)
			VALUES (${userId}, ${folderId ?? null}, ${sql2.json(value)}::jsonb)
			RETURNING id, folder_id, value, created_at
		`);
  });
  return present(row, value);
}
async function updateRecord(userId, id2, draft) {
  const value = storedValue(draft);
  const row = await changePhotos(userId, draftPhotos2(draft), async (tx) => {
    const updated = await tx.first(sql2`
			UPDATE vinyl_records SET value = ${sql2.json(value)}::jsonb, updated_at = now()
			WHERE user_id = ${userId} AND id = ${id2}
			RETURNING id, folder_id, value, created_at
		`);
    if (updated === null) throw noRecord();
    return updated;
  });
  return present(row, value);
}
async function removeRecords(userId, ids) {
  await changePhotos(
    userId,
    [],
    (tx) => tx.exec(sql2`DELETE FROM vinyl_records WHERE user_id = ${userId} AND id = ANY(${ids}::uuid[])`)
  );
}
async function setFolder(userId, ids, folderId, tx) {
  await tx.exec(sql2`
		UPDATE vinyl_records SET folder_id = ${folderId}, updated_at = now()
		WHERE user_id = ${userId} AND id = ANY(${ids}::uuid[])
	`);
}
function moveRecords(userId, ids, folderId) {
  return changeVinyl(userId, async (tx) => {
    if (folderId !== null) await checkFolder(userId, folderId, tx);
    await setFolder(userId, ids, folderId, tx);
  });
}
function listFolders(userId, q = db) {
  return q.many(sql2`
		SELECT id, name FROM vinyl_folders WHERE user_id = ${userId} ORDER BY position, id
	`);
}
function addFolder(userId, { name, recordIds: recordIds2 = [] }) {
  return changeVinyl(userId, async (tx) => {
    const { held, last } = await tx.one(sql2`
			SELECT count(*)::int AS held, coalesce(max(position), 0) AS last FROM vinyl_folders
			WHERE user_id = ${userId}
		`);
    if (held >= MAX_FOLDERS) {
      throw new DataError("too-many-folders", `You can keep up to ${MAX_FOLDERS} folders`);
    }
    const folder = await tx.one(sql2`
			INSERT INTO vinyl_folders (user_id, name, position)
			VALUES (${userId}, ${name}, ${last + 1})
			RETURNING id, name
		`);
    if (recordIds2.length > 0) await setFolder(userId, recordIds2, folder.id, tx);
    return folder;
  });
}
async function renameFolder(userId, id2, name) {
  const folder = await db.first(sql2`
		UPDATE vinyl_folders SET name = ${name} WHERE user_id = ${userId} AND id = ${id2}
		RETURNING id, name
	`);
  if (folder === null) throw noFolder();
  return folder;
}
function orderFolders(userId, ids) {
  return changeVinyl(userId, async (tx) => {
    const left = (await listFolders(userId, tx)).map((folder) => folder.id);
    const order = [.../* @__PURE__ */ new Set([...ids, ...left])];
    await tx.exec(sql2`
			UPDATE vinyl_folders SET position = ordered.position
			FROM unnest(${order}::uuid[]) WITH ORDINALITY AS ordered (id, position)
			WHERE vinyl_folders.user_id = ${userId} AND vinyl_folders.id = ordered.id
		`);
    return listFolders(userId, tx);
  });
}
function removeFolder(userId, id2) {
  return changeVinyl(userId, async (tx) => {
    const removed = await tx.exec(
      sql2`DELETE FROM vinyl_folders WHERE user_id = ${userId} AND id = ${id2}`
    );
    if (removed === 0) throw noFolder();
  });
}
function deleteVinyl(userId) {
  return changeVinyl(userId, async (tx) => {
    await tx.exec(sql2`DELETE FROM vinyl_records WHERE user_id = ${userId}`);
    await tx.exec(sql2`DELETE FROM vinyl_folders WHERE user_id = ${userId}`);
  });
}

// src/handlers/visits.ts
var MAX_REGIONS = 1e3;
function names(input) {
  if (!Array.isArray(input)) return [];
  const found = /* @__PURE__ */ new Set();
  for (const entry of input) {
    if (typeof entry !== "string") continue;
    const trimmed = entry.trim();
    if (trimmed !== "") found.add(trimmed);
  }
  return [...found].sort((a, b) => a.localeCompare(b));
}
function parseVisits(input) {
  if (typeof input !== "object" || input === null) return { states: [], countries: [] };
  const { states, countries } = input;
  return { states: names(states), countries: names(countries) };
}
async function seed(userId, q) {
  const places = await storedPlaces(userId, q);
  return parseVisits({
    states: places.map((place) => place.state),
    countries: places.map((place) => place.country)
  });
}
async function readVisits(userId, document, q) {
  return document === void 0 ? seed(userId, q) : parseVisits(document);
}
async function listVisits(userId) {
  return readVisits(userId, await readDocument(userId, "visits"));
}
function setVisit(userId, scope, region, visited) {
  return changeDocument(userId, "visits", async (document, tx) => {
    const held = await readVisits(userId, document, tx);
    const regions = new Set(held[scope]);
    if (visited && !regions.has(region) && regions.size >= MAX_REGIONS) {
      throw new DataError(
        "too-many-regions",
        `You can mark up to ${MAX_REGIONS.toLocaleString("en-US")} regions`
      );
    }
    if (visited) regions.add(region);
    else regions.delete(region);
    const next = { ...held, [scope]: names([...regions]) };
    return { result: next, value: next };
  });
}

// src/routes/account.ts
var getAccountDataRoute = createRoute({
  method: "get",
  path: "/account",
  tags: ["Account"],
  summary: "Get all of a user's data",
  description: "Every app's data of the user, for their export.",
  responses: {
    200: jsonResponse(AccountDataSchema, "The user's data"),
    401: errorResponse("No user")
  }
});
var deleteAccountDataRoute = createRoute({
  method: "delete",
  path: "/account",
  tags: ["Account"],
  summary: "Delete all of a user's data",
  description: "Deletes every app's data of the user and all their photos, when their account is deleted.",
  responses: {
    204: { description: "Data deleted" },
    401: errorResponse("No user")
  }
});
var accountRoutes = createRouter();
accountRoutes.openapi(getAccountDataRoute, async (c) => {
  const { id: id2 } = requireUser(c);
  const [places, visits, trips, predictions2, numbers, folders, records2] = await Promise.all([
    listPlaces(id2),
    listVisits(id2),
    listTrips(id2),
    listAllPicks(id2),
    listNumbers(id2),
    listFolders(id2),
    exportRecords(id2)
  ]);
  return c.json({ places, visits, trips, predictions: predictions2, numbers, vinyl: { folders, records: records2 } }, 200);
});
accountRoutes.openapi(deleteAccountDataRoute, async (c) => {
  const { id: id2 } = requireUser(c);
  await Promise.all([deleteDocuments(id2), deleteVinyl(id2)]);
  await deleteUserPhotos(id2);
  return c.body(null, 204);
});

// src/routes/health.ts
import { createHealthRoute } from "grid";
var health = createHealthRoute({ database: db.ping });

// src/routes/numbers.ts
import { createRoute as createRoute2 } from "@hono/zod-openapi";
import { createRouter as createRouter2, errorResponse as errorResponse2, jsonRequest, jsonResponse as jsonResponse2 } from "grid";
var getStatsRoute = createRoute2({
  method: "get",
  path: "/games/numbers/stats",
  tags: ["Numbers"],
  summary: "Get your numbers stats",
  description: "The stats of each mode.",
  responses: {
    200: jsonResponse2(NumbersStatsSchema, "Stats"),
    401: errorResponse2("Not signed in")
  }
});
var recordResultRoute = createRoute2({
  method: "post",
  path: "/games/numbers/results",
  tags: ["Numbers"],
  summary: "Count a finished run",
  description: "Only the first run of each seed counts in each mode. A replay, a later run of a seed, changes no stat, and the answer is the stats as they were.",
  middleware: [requireRole("user")],
  request: {
    body: jsonRequest(NumbersResultSchema)
  },
  responses: {
    200: jsonResponse2(NumbersStatsSchema, "The new stats"),
    400: errorResponse2("Invalid result"),
    401: errorResponse2("Not signed in"),
    403: errorResponse2("No user role, or email not verified")
  }
});
var numbersRoutes = createRouter2();
numbersRoutes.openapi(getStatsRoute, async (c) => {
  return c.json(await readNumbersStats(requireUser(c).id), 200);
});
numbersRoutes.openapi(recordResultRoute, async (c) => {
  return c.json(await recordNumbersResult(requireUser(c).id, c.req.valid("json")), 200);
});

// src/routes/photos.ts
import { createRoute as createRoute3 } from "@hono/zod-openapi";
import { createRouter as createRouter3, errorResponse as errorResponse3, jsonRequest as jsonRequest2, jsonResponse as jsonResponse3 } from "grid";
var createUploadRoute = createRoute3({
  method: "post",
  path: "/photos/uploads",
  tags: ["Photos"],
  summary: "Start a photo upload",
  description: "Answers with a key and a URL to PUT the photo to. Once uploaded, a visit, trip or vinyl record draft sends the key, and the save keeps the photo under a new key it answers with. An upload no save keeps within a day is deleted.",
  middleware: [requireRole("user")],
  request: {
    body: jsonRequest2(PhotoUploadRequestSchema)
  },
  responses: {
    200: jsonResponse3(PhotoUploadSchema, "Upload ready"),
    400: errorResponse3("Not a JPEG, PNG or WebP, or larger than 15 MB"),
    401: errorResponse3("Not signed in"),
    403: errorResponse3("No user role, or email not verified"),
    429: errorResponse3("Too many uploads today"),
    503: errorResponse3("Photos are unavailable")
  }
});
var photosRoutes = createRouter3();
photosRoutes.openapi(createUploadRoute, async (c) => {
  const { contentType, size } = c.req.valid("json");
  const key = newUploadKey(requireUser(c).id, PHOTO_TYPES[contentType]);
  return c.json({ key, uploadUrl: await uploadUrl(key, contentType, size) }, 200);
});

// src/routes/places.ts
import { createRoute as createRoute4, z as z3 } from "@hono/zod-openapi";
import { createRouter as createRouter4, errorResponse as errorResponse4, jsonRequest as jsonRequest3, jsonResponse as jsonResponse4 } from "grid";
var params = z3.object({ id: z3.string().min(1).openapi({ description: "The id of the place" }) });
var listPlacesRoute = createRoute4({
  method: "get",
  path: "/places",
  tags: ["Places"],
  summary: "List your places",
  description: "Newest visit first.",
  responses: {
    200: jsonResponse4(PlaceListSchema, "Places"),
    401: errorResponse4("Not signed in")
  }
});
var addPlaceRoute = createRoute4({
  method: "post",
  path: "/places",
  tags: ["Places"],
  summary: "Add a place",
  middleware: [requireRole("user")],
  request: {
    body: jsonRequest3(PlaceDraftSchema)
  },
  responses: {
    201: jsonResponse4(PlaceSchema, "Place added"),
    400: errorResponse4(
      "Invalid place, a visit outside its trip (`visit-outside-trip`), or another user\u2019s photo (`photo-not-yours`)"
    ),
    401: errorResponse4("Not signed in"),
    403: errorResponse4("No user role, or email not verified"),
    409: errorResponse4(
      `Already keeping ${MAX_PLACES} places (\`too-many-places\`), or a photo is no longer available (\`photo-missing\`)`
    )
  }
});
var updatePlaceRoute = createRoute4({
  method: "put",
  path: "/places/{id}",
  tags: ["Places"],
  summary: "Replace a place",
  description: "Keeps its id and when it was added.",
  middleware: [requireRole("user")],
  request: {
    params,
    body: jsonRequest3(PlaceDraftSchema)
  },
  responses: {
    200: jsonResponse4(PlaceSchema, "Place replaced"),
    400: errorResponse4(
      "Invalid place, a visit outside its trip (`visit-outside-trip`), or another user\u2019s photo (`photo-not-yours`)"
    ),
    401: errorResponse4("Not signed in"),
    403: errorResponse4("No user role, or email not verified"),
    404: errorResponse4("No place with that id (`place-not-found`)"),
    409: errorResponse4("A photo is no longer available (`photo-missing`)")
  }
});
var removePlaceRoute = createRoute4({
  method: "delete",
  path: "/places/{id}",
  tags: ["Places"],
  summary: "Remove a place",
  middleware: [requireRole("user")],
  request: {
    params
  },
  responses: {
    204: { description: "Place removed" },
    401: errorResponse4("Not signed in"),
    403: errorResponse4("No user role, or email not verified"),
    404: errorResponse4("No place with that id (`place-not-found`)")
  }
});
var placesRoutes = createRouter4();
placesRoutes.openapi(listPlacesRoute, async (c) => {
  const { id: id2 } = requireUser(c);
  return c.json(await listPlaces(id2), 200);
});
placesRoutes.openapi(addPlaceRoute, async (c) => {
  return c.json(await addPlace(requireUser(c).id, c.req.valid("json")), 201);
});
placesRoutes.openapi(updatePlaceRoute, async (c) => {
  const { id: id2 } = c.req.valid("param");
  return c.json(await updatePlace(requireUser(c).id, id2, c.req.valid("json")), 200);
});
placesRoutes.openapi(removePlaceRoute, async (c) => {
  const { id: id2 } = c.req.valid("param");
  await removePlace(requireUser(c).id, id2);
  return c.body(null, 204);
});

// src/routes/predictions.ts
import { createRoute as createRoute5, z as z4 } from "@hono/zod-openapi";
import { createRouter as createRouter5, errorResponse as errorResponse5, jsonRequest as jsonRequest4, jsonResponse as jsonResponse5 } from "grid";
var weekParams = z4.object({ season: SeasonSchema, week: WeekSchema });
var listPicksRoute = createRoute5({
  method: "get",
  path: "/predictions/{season}",
  tags: ["Predictions"],
  summary: "List your picks of a season",
  description: "Each week with picks, by week number. A week with none is absent.",
  request: {
    params: z4.object({ season: SeasonSchema })
  },
  responses: {
    200: jsonResponse5(SeasonPicksSchema, "Picks"),
    400: errorResponse5("Invalid season"),
    401: errorResponse5("Not signed in")
  }
});
var savePicksRoute = createRoute5({
  method: "put",
  path: "/predictions/{season}/{week}",
  tags: ["Predictions"],
  summary: "Replace your picks of a week",
  description: "The picks app checks which games can still take a pick before it sends them.",
  middleware: [requireRole("user")],
  request: {
    params: weekParams,
    body: jsonRequest4(SavePicksSchema)
  },
  responses: {
    200: jsonResponse5(WeekPicksSchema, "Picks saved"),
    400: errorResponse5("Invalid season, week or picks"),
    401: errorResponse5("Not signed in"),
    403: errorResponse5("No user role, or email not verified")
  }
});
var deletePicksRoute = createRoute5({
  method: "delete",
  path: "/predictions/{season}/{week}",
  tags: ["Predictions"],
  summary: "Delete your picks of a week",
  description: "Sending it twice leaves the same picks.",
  middleware: [requireRole("user")],
  request: {
    params: weekParams
  },
  responses: {
    204: { description: "Picks deleted" },
    400: errorResponse5("Invalid season or week"),
    401: errorResponse5("Not signed in"),
    403: errorResponse5("No user role, or email not verified")
  }
});
var predictionsRoutes = createRouter5();
predictionsRoutes.openapi(listPicksRoute, async (c) => {
  const { season } = c.req.valid("param");
  return c.json(await listPicks(requireUser(c).id, season), 200);
});
predictionsRoutes.openapi(savePicksRoute, async (c) => {
  const { season, week } = c.req.valid("param");
  const { picks } = c.req.valid("json");
  return c.json(await savePicks(requireUser(c).id, season, week, picks), 200);
});
predictionsRoutes.openapi(deletePicksRoute, async (c) => {
  const { season, week } = c.req.valid("param");
  await deletePicks(requireUser(c).id, season, week);
  return c.body(null, 204);
});

// src/routes/trips.ts
import { createRoute as createRoute6, z as z5 } from "@hono/zod-openapi";
import { createRouter as createRouter6, errorResponse as errorResponse6, jsonRequest as jsonRequest5, jsonResponse as jsonResponse6 } from "grid";
var params2 = z5.object({ id: z5.string().min(1).openapi({ description: "The id of the trip" }) });
var listTripsRoute = createRoute6({
  method: "get",
  path: "/trips",
  tags: ["Trips"],
  summary: "List your trips",
  description: "Newest `startsOn` first.",
  responses: {
    200: jsonResponse6(TripListSchema, "Trips"),
    401: errorResponse6("Not signed in")
  }
});
var createTripRoute = createRoute6({
  method: "post",
  path: "/trips",
  tags: ["Trips"],
  summary: "Add a trip",
  description: "Adds the trip and records each stop on it, in one change. Every stop must fall in the trip\u2019s days: 400 `visit-outside-trip` otherwise.",
  middleware: [requireRole("user")],
  request: {
    body: jsonRequest5(NewTripSchema)
  },
  responses: {
    201: jsonResponse6(CreatedTripSchema, "Trip added"),
    400: errorResponse6(
      "Invalid trip, a stop outside its days (`visit-outside-trip`), a stop naming no place of yours (`stop-place-not-found`), or another user\u2019s photo (`photo-not-yours`)"
    ),
    401: errorResponse6("Not signed in"),
    403: errorResponse6("No user role, or email not verified"),
    409: errorResponse6(
      `Already keeping ${MAX_TRIPS} trips (\`too-many-trips\`), or as many places or visits as allowed (\`too-many-places\`, \`too-many-visits\`), or a photo is no longer available (\`photo-missing\`)`
    )
  }
});
var updateTripRoute = createRoute6({
  method: "put",
  path: "/trips/{id}",
  tags: ["Trips"],
  summary: "Replace a trip",
  description: "Keeps its id, when it was added, its visits, and their order.",
  middleware: [requireRole("user")],
  request: {
    params: params2,
    body: jsonRequest5(TripDraftSchema)
  },
  responses: {
    200: jsonResponse6(TripSchema, "Trip replaced"),
    400: errorResponse6("Invalid trip, or another user\u2019s photo (`photo-not-yours`)"),
    401: errorResponse6("Not signed in"),
    403: errorResponse6("No user role, or email not verified"),
    404: errorResponse6("No trip with that id (`trip-not-found`)"),
    409: errorResponse6(
      "The new days would leave out one of its visits (`trip-days-exclude-visits`), or a photo is no longer available (`photo-missing`)"
    )
  }
});
var orderTripRoute = createRoute6({
  method: "put",
  path: "/trips/{id}/order",
  tags: ["Trips"],
  summary: "Order the visits of a trip",
  description: "Replaces the trip\u2019s `visitOrder`. An id that names no visit of the trip is left out.",
  middleware: [requireRole("user")],
  request: {
    params: params2,
    body: jsonRequest5(TripOrderSchema)
  },
  responses: {
    200: jsonResponse6(TripSchema, "Visits ordered"),
    400: errorResponse6("Invalid order"),
    401: errorResponse6("Not signed in"),
    403: errorResponse6("No user role, or email not verified"),
    404: errorResponse6("No trip with that id (`trip-not-found`)")
  }
});
var removeTripRoute = createRoute6({
  method: "delete",
  path: "/trips/{id}",
  tags: ["Trips"],
  summary: "Remove a trip",
  description: "Its visits stay on their places, without the trip. Its photos are deleted.",
  middleware: [requireRole("user")],
  request: {
    params: params2
  },
  responses: {
    204: { description: "Trip removed" },
    401: errorResponse6("Not signed in"),
    403: errorResponse6("No user role, or email not verified"),
    404: errorResponse6("No trip with that id (`trip-not-found`)")
  }
});
var tripsRoutes = createRouter6();
tripsRoutes.openapi(listTripsRoute, async (c) => {
  return c.json(await listTrips(requireUser(c).id), 200);
});
tripsRoutes.openapi(createTripRoute, async (c) => {
  return c.json(await createTrip(requireUser(c).id, c.req.valid("json")), 201);
});
tripsRoutes.openapi(updateTripRoute, async (c) => {
  const { id: id2 } = c.req.valid("param");
  return c.json(await updateTrip(requireUser(c).id, id2, c.req.valid("json")), 200);
});
tripsRoutes.openapi(orderTripRoute, async (c) => {
  const { id: id2 } = c.req.valid("param");
  return c.json(await orderTrip(requireUser(c).id, id2, c.req.valid("json").visitIds), 200);
});
tripsRoutes.openapi(removeTripRoute, async (c) => {
  const { id: id2 } = c.req.valid("param");
  await removeTrip(requireUser(c).id, id2);
  return c.body(null, 204);
});

// src/routes/vinyl.ts
import { createRoute as createRoute7, z as z6 } from "@hono/zod-openapi";
import { createRouter as createRouter7, errorResponse as errorResponse7, jsonRequest as jsonRequest6, jsonResponse as jsonResponse7 } from "grid";
var tags = ["Vinyl"];
var idParams = (of) => z6.object({ id: z6.uuid("`id` must be an id.").openapi({ description: `The id of the ${of}` }) });
var notSignedIn = errorResponse7("Not signed in");
var notAllowed = errorResponse7("No user role, or email not verified");
var noRecord2 = errorResponse7("No record with that id (`record-not-found`)");
var noFolder2 = errorResponse7("No folder with that id (`folder-not-found`)");
var listFoldersRoute = createRoute7({
  method: "get",
  path: "/vinyl/folders",
  tags,
  summary: "List your folders",
  description: "In the order you put them.",
  responses: {
    200: jsonResponse7(FolderListSchema, "Folders"),
    401: notSignedIn
  }
});
var addFolderRoute = createRoute7({
  method: "post",
  path: "/vinyl/folders",
  tags,
  summary: "Add a folder",
  description: "It comes after the others. `recordIds` move into it in the same change.",
  middleware: [requireRole("user")],
  request: { body: jsonRequest6(NewFolderSchema) },
  responses: {
    201: jsonResponse7(FolderSchema, "Folder added"),
    400: errorResponse7("Invalid folder"),
    401: notSignedIn,
    403: notAllowed,
    409: errorResponse7(`Already keeping ${MAX_FOLDERS} folders (\`too-many-folders\`)`)
  }
});
var orderFoldersRoute = createRoute7({
  method: "put",
  path: "/vinyl/folders/order",
  tags,
  summary: "Order your folders",
  description: "A folder that the order leaves out comes last.",
  middleware: [requireRole("user")],
  request: { body: jsonRequest6(FolderOrderSchema) },
  responses: {
    200: jsonResponse7(FolderListSchema, "Folders ordered"),
    400: errorResponse7("Invalid order"),
    401: notSignedIn,
    403: notAllowed
  }
});
var renameFolderRoute = createRoute7({
  method: "put",
  path: "/vinyl/folders/{id}",
  tags,
  summary: "Rename a folder",
  middleware: [requireRole("user")],
  request: { params: idParams("folder"), body: jsonRequest6(FolderDraftSchema) },
  responses: {
    200: jsonResponse7(FolderSchema, "Folder renamed"),
    400: errorResponse7("Invalid folder"),
    401: notSignedIn,
    403: notAllowed,
    404: noFolder2
  }
});
var removeFolderRoute = createRoute7({
  method: "delete",
  path: "/vinyl/folders/{id}",
  tags,
  summary: "Remove a folder",
  description: "Its records stay, in no folder.",
  middleware: [requireRole("user")],
  request: { params: idParams("folder") },
  responses: {
    204: { description: "Folder removed" },
    401: notSignedIn,
    403: notAllowed,
    404: noFolder2
  }
});
var listRecordsRoute = createRoute7({
  method: "get",
  path: "/vinyl",
  tags,
  summary: "List your records",
  description: "Newest added first, without their tracks.",
  responses: {
    200: jsonResponse7(VinylListSchema, "Records"),
    401: notSignedIn
  }
});
var addRecordRoute = createRoute7({
  method: "post",
  path: "/vinyl",
  tags,
  summary: "Add a record",
  middleware: [requireRole("user")],
  request: { body: jsonRequest6(NewVinylRecordSchema) },
  responses: {
    201: jsonResponse7(VinylRecordSchema, "Record added"),
    400: errorResponse7("Invalid record, or another user\u2019s photo (`photo-not-yours`)"),
    401: notSignedIn,
    403: notAllowed,
    404: noFolder2,
    409: errorResponse7(
      `Already keeping ${MAX_RECORDS} records (\`too-many-records\`), or a photo is no longer available (\`photo-missing\`)`
    )
  }
});
var moveRecordsRoute = createRoute7({
  method: "post",
  path: "/vinyl/move",
  tags,
  summary: "Move records to a folder",
  description: "All in one change.",
  middleware: [requireRole("user")],
  request: { body: jsonRequest6(MoveVinylSchema) },
  responses: {
    204: { description: "Records moved" },
    400: errorResponse7("Invalid ids"),
    401: notSignedIn,
    403: notAllowed,
    404: noFolder2
  }
});
var removeRecordsRoute = createRoute7({
  method: "post",
  path: "/vinyl/remove",
  tags,
  summary: "Remove records",
  description: "All in one change. Their photos are deleted.",
  middleware: [requireRole("user")],
  request: { body: jsonRequest6(RemoveVinylSchema) },
  responses: {
    204: { description: "Records removed" },
    400: errorResponse7("Invalid ids"),
    401: notSignedIn,
    403: notAllowed
  }
});
var readRecordRoute = createRoute7({
  method: "get",
  path: "/vinyl/{id}",
  tags,
  summary: "Get a record",
  description: "With its tracks.",
  request: { params: idParams("record") },
  responses: {
    200: jsonResponse7(VinylRecordSchema, "Record"),
    401: notSignedIn,
    404: noRecord2
  }
});
var updateRecordRoute = createRoute7({
  method: "put",
  path: "/vinyl/{id}",
  tags,
  summary: "Replace a record",
  description: "Keeps its id, its folder and when it was added.",
  middleware: [requireRole("user")],
  request: { params: idParams("record"), body: jsonRequest6(VinylDraftSchema) },
  responses: {
    200: jsonResponse7(VinylRecordSchema, "Record replaced"),
    400: errorResponse7("Invalid record, or another user\u2019s photo (`photo-not-yours`)"),
    401: notSignedIn,
    403: notAllowed,
    404: noRecord2,
    409: errorResponse7("A photo is no longer available (`photo-missing`)")
  }
});
var vinylRoutes = createRouter7();
vinylRoutes.openapi(listFoldersRoute, async (c) => {
  return c.json(await listFolders(requireUser(c).id), 200);
});
vinylRoutes.openapi(addFolderRoute, async (c) => {
  return c.json(await addFolder(requireUser(c).id, c.req.valid("json")), 201);
});
vinylRoutes.openapi(orderFoldersRoute, async (c) => {
  return c.json(await orderFolders(requireUser(c).id, c.req.valid("json").ids), 200);
});
vinylRoutes.openapi(renameFolderRoute, async (c) => {
  const { id: id2 } = c.req.valid("param");
  return c.json(await renameFolder(requireUser(c).id, id2, c.req.valid("json").name), 200);
});
vinylRoutes.openapi(removeFolderRoute, async (c) => {
  await removeFolder(requireUser(c).id, c.req.valid("param").id);
  return c.body(null, 204);
});
vinylRoutes.openapi(listRecordsRoute, async (c) => {
  return c.json(await listRecords(requireUser(c).id), 200);
});
vinylRoutes.openapi(addRecordRoute, async (c) => {
  return c.json(await addRecord(requireUser(c).id, c.req.valid("json")), 201);
});
vinylRoutes.openapi(moveRecordsRoute, async (c) => {
  const { ids, folderId } = c.req.valid("json");
  await moveRecords(requireUser(c).id, ids, folderId);
  return c.body(null, 204);
});
vinylRoutes.openapi(removeRecordsRoute, async (c) => {
  await removeRecords(requireUser(c).id, c.req.valid("json").ids);
  return c.body(null, 204);
});
vinylRoutes.openapi(readRecordRoute, async (c) => {
  return c.json(await readRecord(requireUser(c).id, c.req.valid("param").id), 200);
});
vinylRoutes.openapi(updateRecordRoute, async (c) => {
  const { id: id2 } = c.req.valid("param");
  return c.json(await updateRecord(requireUser(c).id, id2, c.req.valid("json")), 200);
});

// src/routes/visits.ts
import { createRoute as createRoute8, z as z7 } from "@hono/zod-openapi";
import { createRouter as createRouter8, errorResponse as errorResponse8, jsonRequest as jsonRequest7, jsonResponse as jsonResponse8 } from "grid";
var listVisitsRoute = createRoute8({
  method: "get",
  path: "/visits",
  tags: ["Visits"],
  summary: "List your visited regions",
  description: "Each scope alphabetical. Before the first change, the regions of your places count as visited.",
  responses: {
    200: jsonResponse8(VisitsSchema, "Visited regions"),
    401: errorResponse8("Not signed in")
  }
});
var setVisitRoute = createRoute8({
  method: "put",
  path: "/visits/{scope}/{region}",
  tags: ["Visits"],
  summary: "Mark a region visited or not",
  description: "Answers with both scopes. Sending it twice leaves the same set.",
  middleware: [requireRole("user")],
  request: {
    params: z7.object({
      scope: VisitScopeSchema,
      region: RegionSchema.openapi({ description: "The name its atlas gives the region" })
    }),
    body: jsonRequest7(SetVisitSchema)
  },
  responses: {
    200: jsonResponse8(VisitsSchema, "Visited regions"),
    400: errorResponse8("Invalid scope, region or body"),
    401: errorResponse8("Not signed in"),
    403: errorResponse8("No user role, or email not verified"),
    409: errorResponse8(
      `Already marking ${MAX_REGIONS} regions in the scope (\`too-many-regions\`)`
    )
  }
});
var visitsRoutes = createRouter8();
visitsRoutes.openapi(listVisitsRoute, async (c) => {
  return c.json(await listVisits(requireUser(c).id), 200);
});
visitsRoutes.openapi(setVisitRoute, async (c) => {
  const { scope, region } = c.req.valid("param");
  const { visited } = c.req.valid("json");
  return c.json(await setVisit(requireUser(c).id, scope, region, visited), 200);
});

// src/app.ts
var BASE_PATH = "/api";
var HEALTH_PATH = `${BASE_PATH}/health`;
var UPLOADS_A_DAY = 300;
function createMimirApp() {
  const app = createApp({
    basePath: BASE_PATH,
    title: "Mimir",
    description: "App data, reached through bifrost",
    logger: logger()
  });
  const limit = rateLimit({ rate: 2, burst: 60, key: userKey });
  app.use(`${BASE_PATH}/*`, except(HEALTH_PATH, apiKeyAuth(), forwardedUser(), limit));
  app.use(
    `${BASE_PATH}/photos/uploads`,
    rateLimit({ rate: UPLOADS_A_DAY / 86400, burst: UPLOADS_A_DAY, key: userKey })
  );
  return app.route(BASE_PATH, health).route(BASE_PATH, accountRoutes).route(BASE_PATH, placesRoutes).route(BASE_PATH, visitsRoutes).route(BASE_PATH, tripsRoutes).route(BASE_PATH, photosRoutes).route(BASE_PATH, predictionsRoutes).route(BASE_PATH, numbersRoutes).route(BASE_PATH, vinylRoutes);
}

// src/index.ts
startService({
  name: "mimir",
  fetch: createMimirApp().fetch,
  port: environment().PORT,
  docs: "/api/docs",
  logger: logger(),
  onShutdown: async () => {
    await resizesDone();
    await db.close();
  }
});
//# sourceMappingURL=index.js.map