import { ImageResponse } from "next/og";

export const size = { width: 180, height: 180 };
export const contentType = "image/png";

/**
 * Home-screen icon for iPhone and iPad ("Add to Home Screen"), which ignores
 * favicon.ico and otherwise shows a screenshot of the page. The same black
 * AW mark the studio sidebar uses.
 */
export default function AppleIcon() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "#0f0f0f",
          color: "#ffffff",
          fontSize: 72,
          fontWeight: 700,
          letterSpacing: 2,
        }}
      >
        AW
      </div>
    ),
    size
  );
}
