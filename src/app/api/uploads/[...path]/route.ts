import { errorResponse } from "@/lib/api/errors";
import { NextResponse } from "next/server";

// GET /api/uploads/[...path]: Serves locally stored upload files in development (production uses Cloudflare R2 URLs directly).
// Auth: public
// Errors: 400, 404
export async function GET(_request: Request, { params }: { params: Promise<{ path: string[] }> }) {
  const { path: segments } = await params;
  if (
    segments.length === 0 ||
    segments.some(
      (seg) =>
        !seg ||
        seg === "." ||
        seg === ".." ||
        seg.includes("/") ||
        seg.includes("\\") ||
        seg.includes("\0")
    )
  ) {
    return errorResponse(400, "Invalid path");
  }
  const relativePath = segments.join("/");

  const fs = await import("fs/promises");
  const pathModule = await import("path");

  let filePath: string;
  try {
    const baseDir = await fs.realpath(pathModule.resolve(process.cwd(), "uploads"));
    const candidate = pathModule.resolve(baseDir, relativePath);
    if (!candidate.startsWith(baseDir + pathModule.sep)) {
      return errorResponse(400, "Invalid path");
    }
    const resolvedFile = await fs.realpath(candidate);
    if (!resolvedFile.startsWith(baseDir + pathModule.sep)) {
      return errorResponse(400, "Invalid path");
    }
    filePath = resolvedFile;
  } catch {
    return errorResponse(404, "Not found");
  }

  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) {
      return errorResponse(404, "Not found");
    }

    const buffer = await fs.readFile(filePath);

    // Determine content type from extension
    const ext = pathModule.extname(filePath).toLowerCase();
    const mimeTypes: Record<string, string> = {
      ".jpg": "image/jpeg",
      ".jpeg": "image/jpeg",
      ".png": "image/png",
      ".webp": "image/webp",
      ".gif": "image/gif",
      ".svg": "image/svg+xml",
    };
    const contentType = mimeTypes[ext] ?? "application/octet-stream";

    // Stored SVGs can contain scripts. Force download and sandbox them so they
    // can never execute as a top-level document; <img> rendering still works
    // (it ignores Content-Disposition and never runs scripts inside an SVG).
    const headers: Record<string, string> =
      ext === ".svg"
        ? {
            "Content-Type": contentType,
            "Cache-Control": "public, max-age=31536000, immutable",
            "Content-Disposition": "attachment",
            "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
            "X-Content-Type-Options": "nosniff",
          }
        : {
            "Content-Type": contentType,
            "Cache-Control": "public, max-age=31536000, immutable",
          };

    return new NextResponse(buffer, { status: 200, headers });
  } catch {
    return errorResponse(404, "Not found");
  }
}
