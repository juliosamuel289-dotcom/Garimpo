export function getHighResolutionMercadoLivreImageUrl(value, format = "webp") {
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    (url.hostname !== "mlstatic.com" &&
      !url.hostname.endsWith(".mlstatic.com"))
  ) {
    return value;
  }

  const extension =
    format === "jpeg" ? "jpg" : format === "webp" ? "webp" : null;
  if (!extension) {
    throw new Error("Image format must be jpeg or webp.");
  }

  const highResolutionPath = url.pathname.replace(
    /-(?:AB(?:-[^.]+)?|F|O)\.(?:webp|jpe?g)$/i,
    `-F.${extension}`,
  );
  if (highResolutionPath === url.pathname) {
    return value;
  }

  url.pathname = highResolutionPath;
  return url.href;
}
