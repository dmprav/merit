export { publicIdFromRef } from "@merit/public-id";

export const resourceRef = (title: string, publicId: string) => {
  const slug =
    title
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .slice(0, 80)
      .replace(/^-+|-+$/g, "") || "item";

  return `${slug}-${publicId}`;
};
