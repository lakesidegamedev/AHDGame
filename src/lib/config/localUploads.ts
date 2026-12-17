import { ApiError } from "@/lib/api/errors";

export function assertLocalUploadsAllowed(): void {
  if (process.env.NODE_ENV === "production" && process.env.AHD_ALLOW_LOCAL_UPLOADS !== "1") {
    throw new ApiError(503, "Image uploads are temporarily unavailable.");
  }
}
