import { fitWithin } from './papers';

/** The API takes files up to 2 MB. */
const MAX_BYTES = 2 * 1024 * 1024;
/** Enough to read a licence or a registration paper. */
const MAX_SIDE_PX = 2_000;

/** Phone photos are often over the limit, so a big one is shrunk. Anything else is sent as it is. */
export async function readyToSend(file: File): Promise<File> {
  if (file.size <= MAX_BYTES || !file.type.startsWith('image/')) {
    return file;
  }
  const photo = await createImageBitmap(file);
  const size = fitWithin(photo.width, photo.height, MAX_SIDE_PX);
  const canvas = document.createElement('canvas');
  canvas.width = size.width;
  canvas.height = size.height;
  canvas.getContext('2d')?.drawImage(photo, 0, 0, size.width, size.height);
  photo.close();
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, 'image/jpeg', 0.85),
  );
  const name = `${file.name.replace(/\.\w+$/, '')}.jpg`;
  return blob ? new File([blob], name, { type: 'image/jpeg' }) : file;
}
