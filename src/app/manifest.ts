import type { MetadataRoute } from "next";
import enMessages from "../../messages/en.json";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: enMessages.app.name,
    short_name: enMessages.app.name,
    description: enMessages.app.description,
    start_url: "/",
    display: "standalone",
    background_color: "#16171d",
    theme_color: "#16171d",
    icons: [
      {
        src: "/icon-192.png",
        sizes: "192x192",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/icon-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/icon-maskable-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
      {
        src: "/icon.svg",
        sizes: "any",
        type: "image/svg+xml",
        purpose: "any",
      },
    ],
  };
}
