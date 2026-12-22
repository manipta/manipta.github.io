const sharp = require("sharp");
const path = require("path");

async function fixSplashScreen() {
  const inputPath = path.join(__dirname, "public", "splash.png");
  const outputPath = path.join(__dirname, "assets", "splash.png");

  // Load original splash
  const image = sharp(inputPath);
  const metadata = await image.metadata();

  // Get color at 0,0 to use as background
  const { data } = await image.clone().extract({ left: 0, top: 0, width: 1, height: 1 }).raw().toBuffer({ resolveWithObject: true });
  const bgColor = { r: data[0], g: data[1], b: data[2], alpha: data[3] !== undefined ? data[3] / 255 : 1 };

  console.log(`Original splash size: ${metadata.width}x${metadata.height}`);
  console.log(`Background color: rgb(${bgColor.r}, ${bgColor.g}, ${bgColor.b})`);

  // Crop the bottom 220 pixels to remove the "loading" bar (1024 - 220 = 804)
  const cropHeight = Math.floor(metadata.height * 0.78);
  const cropped = await image.clone().extract({ left: 0, top: 0, width: metadata.width, height: cropHeight }).toBuffer();

  // Capacitor standard splash size is 2732x2732
  const splashSize = 2732;

  // We want the cropped image to be reasonably sized in the center, maybe 1200 pixels wide
  const targetWidth = 1200;
  const targetHeight = Math.floor(cropHeight * (targetWidth / metadata.width));

  const resized = await sharp(cropped).resize(targetWidth, targetHeight).toBuffer();

  // Create full splash image
  await sharp({
    create: {
      width: splashSize,
      height: splashSize,
      channels: 4,
      background: bgColor
    }
  })
    .composite([{ input: resized, gravity: 'center' }])
    .toFile(outputPath);

  console.log(`Saved fixed splash to ${outputPath}`);
}

fixSplashScreen().catch(console.error);
