/** Reduce camera images before upload while keeping the original when encoding does not help. */
export async function preparePhoto(file: File): Promise<File> {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) return file;
  try {
    const bitmap = await createImageBitmap(file);
    try {
      const scale = Math.min(1, 1_800 / Math.max(bitmap.width, bitmap.height));
      if (scale === 1) return file;
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext("2d");
      if (!context) return file;
      context.fillStyle = "white";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const jpeg = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/jpeg", 0.9),
      );
      return jpeg && jpeg.size < file.size
        ? new File([jpeg], file.name.replace(/\.[^.]+$/, "") + ".jpg", { type: jpeg.type })
        : file;
    } finally {
      bitmap.close();
    }
  } catch {
    return file;
  }
}
