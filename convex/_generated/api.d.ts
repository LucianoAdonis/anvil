/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as cardGlyphs from "../cardGlyphs.js";
import type * as cardPage from "../cardPage.js";
import type * as cardPicture from "../cardPicture.js";
import type * as cards from "../cards.js";
import type * as filters from "../filters.js";
import type * as http from "../http.js";
import type * as limits from "../limits.js";
import type * as results from "../results.js";
import type * as signature from "../signature.js";
import type * as svgCanvas from "../svgCanvas.js";
import type * as tickets from "../tickets.js";
import type * as validate from "../validate.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  cardGlyphs: typeof cardGlyphs;
  cardPage: typeof cardPage;
  cardPicture: typeof cardPicture;
  cards: typeof cards;
  filters: typeof filters;
  http: typeof http;
  limits: typeof limits;
  results: typeof results;
  signature: typeof signature;
  svgCanvas: typeof svgCanvas;
  tickets: typeof tickets;
  validate: typeof validate;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
