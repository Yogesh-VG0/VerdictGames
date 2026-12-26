import { publicNewsResponse } from "../response";

export const dynamic = "force-dynamic";

export function GET() {
  return publicNewsResponse("news_popular");
}
