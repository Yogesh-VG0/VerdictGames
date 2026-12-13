type ProductIdentity = { title?: string; name?: string; id?: number | string; rawg_id?: number | null; steam_app_id?: number | null; slug?: string };
export function isReviewedSoftware(row: ProductIdentity): boolean;
export function isPublicContentAllowed(row: ProductIdentity & { tags?: (string | { name?: string; slug?: string })[] | null; genres?: (string | { name?: string; slug?: string })[] | null; description?: string | null; is_adult?: boolean | null }): boolean;
export function isPublicRawgContentAllowed(row: { id?:number; name?:string;tags?:Array<{name?:string;slug?:string}>|null;genres?:Array<{name?:string;slug?:string}>|null;esrb_rating?:{name?:string;slug?:string}|null }):boolean;
export function hasSteamAdultOnlyDescriptor(app: { steam_appid?: number; content_descriptors?: { ids?: unknown } } | null | undefined, appId: number | null | undefined): boolean;
