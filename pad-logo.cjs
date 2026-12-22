const sharp = require("sharp");
const path = require("path");

async function padLogo() {
  const assetsDir = path.join(__dirname, "assets");
  const logoPath = path.join(assetsDir, "logo1.png"); // The backup original
  const logoOutPath = path.join(assetsDir, "logo-padded.png");

  const metadata = await sharp(logoPath).metadata();
  const width = metadata.width;
  const height = metadata.height;

  // Scale down the inner logo to 45% to guarantee it fits safely in any circular mask
  const newInnerSize = Math.round(width * 0.45);

  console.log(`Original size: ${width}x${height}`);
  console.log(`Scaling inner logo to ${newInnerSize}x${newInnerSize}`);

  const resizedLogo = await sharp(logoPath)
    .resize(newInnerSize, newInnerSize, { fit: 'contain', background: { r: 255, g: 255, b: 255, alpha: 0 } })
    .toBuffer();

  // Create a solid WHITE background to ensure no black edges anywhere
  await sharp({
    create: {
      width: width,
      height: height,
      channels: 4,
      background: { r: 255, g: 255, b: 255, alpha: 1 }
    }
  })
    .composite([
      {
        input: resizedLogo,
        gravity: 'center'
      }
    ])
    .toFile(logoOutPath);

  console.log(`Saved padded logo to ${logoOutPath}`);
}

padLogo().catch(console.error);
