import path from "node:path";
import sharp from "sharp";

// Generate the social card at build time, keeping the source artwork untouched.
export const dynamic = "force-static";

export async function GET() {
  const bytes = await sharp(path.join(process.cwd(), "public", "og-default.png"))
    .resize(1200, 630, { fit: "contain", background: "#101018" })
    .jpeg({ quality: 84, progressive: true })
    .toBuffer();
  if (bytes.length >= 300000) throw new Error("Social card exceeds size budget");
  return new Response(new Uint8Array(bytes), { headers: { "Content-Type": "image/jpeg" } });
}
