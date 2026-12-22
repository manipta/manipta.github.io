const sharp = require("sharp");
const path = require("path");

async function padLogo() {
  const assetsDir = path.join(__dirname, "assets");
  const logoPath = path.join(assetsDir, "logo1.png"); // Using the backup logo1
  const logoOutPath = path.join(assetsDir, "logo-padded-transparent.png");

  // Read the original logo to get its size
  const metadata = await sharp(logoPath).metadata();
  const width = metadata.width;
  const height = metadata.height;

  // We want the inner logo to take up about 60% of the total size so it's safe for circles
  const newInnerSize = Math.round(width * 0.60);

  console.log(`Original size: ${width}x${height}`);
  console.log(`Scaling inner logo to ${newInnerSize}x${newInnerSize}`);

  // Resize inner logo
  const resizedLogo = await sharp(logoPath)
    .resize(newInnerSize, newInnerSize, { fit: 'contain', background: { r: 255, g: 255, b: 255, alpha: 0 } })
    .toBuffer();

  // Create a new image of the original size with TRANSPARENT background and place the resized logo in the center
  await sharp({
    create: {
      width: width,
      height: height,
      channels: 4,
      background: { r: 255, g: 255, b: 255, alpha: 0 } // FULLY TRANSPARENT
    }
  })
    .composite([
      {
        input: resizedLogo,
        gravity: 'center'
      }
    ])
    .toFile(logoOutPath);

  console.log(`Saved transparent padded logo to ${logoOutPath}`);
}

padLogo().catch(console.error);
