import sharp from 'sharp';
import { stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const output = fileURLToPath(new URL('./photo.jpg', import.meta.url));
await sharp({
  create: {
    width: 64,
    height: 64,
    channels: 3,
    background: { r: 215, g: 227, b: 240 },
  },
})
  .jpeg({ quality: 82, mozjpeg: true })
  .toFile(output);

const { size } = await stat(output);
if (size > 50 * 1024) throw new Error(`Ảnh tạo ra vượt 50 KB: ${size} bytes`);
console.log(`Đã tạo ${output} (${size} bytes, JPEG 64×64).`);
