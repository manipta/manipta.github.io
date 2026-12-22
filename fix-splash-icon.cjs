const sharp = require("sharp");
const path = require("path");

async function fixSplashIcon() {
  // The original splash image (your full logo with the loading bar)
  const inputPath = path.join(__dirname, "public", "splash.png");
  const outputPath = path.join(__dirname, "android/app/src/main/res/drawable/splash_icon.png");

  const metadata = await sharp(inputPath).metadata();
  console.log(`Original: ${metadata.width}x${metadata.height}`);

  // Step 1: Crop bottom 22% to remove loading bar
  const cropHeight = Math.floor(metadata.height * 0.78);
  const cropped = await sharp(inputPath)
    .extract({ left: 0, top: 0, width: metadata.width, height: cropHeight })
    .toBuffer();

  // Step 2: The Android 12 splash icon is shown at 288dp inside a 480dp screen center.
  // The icon itself should be 1152x1152px for xxxhdpi (the standard 4x density).
  // The content safe zone is a circle of 2/3 the icon size, so we pad to keep content inside.
  const iconSize = 1152;
  const innerSize = Math.round(iconSize * 0.65); // keep within safe circle

  const resized = await sharp(cropped)
    .resize(innerSize, innerSize, { fit: 'contain', background: { r: 255, g: 255, b: 255, alpha: 0 } })
    .toBuffer();

  await sharp({
    create: {
      width: iconSize,
      height: iconSize,
      channels: 4,
      background: { r: 255, g: 255, b: 255, alpha: 1 }
    }
  })
    .composite([{ input: resized, gravity: 'center' }])
    .png()
    .toFile(outputPath);

  console.log(`Saved fixed splash_icon to ${outputPath}`);
}

fixSplashIcon().catch(console.error);
