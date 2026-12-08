export function getHighResolutionMercadoLivreImageUrl(value) {
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    (url.hostname !== "mlstatic.com" &&
      !url.hostname.endsWith(".mlstatic.com"))
  ) {
    return value;
  }

  const highResolutionPath = url.pathname.replace(
    /-AB(?:-[^.]+)?\.(?:webp|jpe?g)$/i,
    "-F.webp",
  );
  if (highResolutionPath === url.pathname) {
    return value;
  }

  url.pathname = highResolutionPath;
  return url.href;
}
