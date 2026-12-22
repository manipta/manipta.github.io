const sharp = require("sharp");
const path = require("path");
const fs = require("fs");

async function generatePerfectIcons() {
  const assetsDir = path.join(__dirname, "assets");
  const sourceForegroundPath = path.join(assetsDir, "icon-foreground1.png");
  
  if (!fs.existsSync(sourceForegroundPath)) {
    throw new Error(`Source transparent logo not found at: ${sourceForegroundPath}`);
  }

  console.log("Analyzing source logo...");
  const img = sharp(sourceForegroundPath);
  const metadata = await img.metadata();
  const { data, info } = await img.raw().toBuffer({ resolveWithObject: true });

  // 1. Find the bounding box of the non-transparent pixels, ignoring black borders/stripes
  let minY = -1, maxY = -1;
  let minX = info.width, maxX = 0;
  
  for (let y = 0; y < info.height; y++) {
    let rSum = 0, gSum = 0, bSum = 0, count = 0;
    for (let x = 0; x < info.width; x++) {
      const idx = (y * info.width + x) * 4;
      const alpha = data[idx + 3];
      if (alpha > 10) {
        rSum += data[idx];
        gSum += data[idx + 1];
        bSum += data[idx + 2];
        count++;
      }
    }
    
    if (count > 0) {
      const avgR = rSum / count;
      const avgG = gSum / count;
      const avgB = bSum / count;
      const brightness = (avgR + avgG + avgB) / 3;
      
      // If the row is not black/grey letterboxing (brightness > 50)
      if (brightness > 50) {
        if (minY === -1) {
          minY = y;
        }
        maxY = y;
        
        // Find left/right bounds for this valid row
        for (let x = 0; x < info.width; x++) {
          const idx = (y * info.width + x) * 4;
          if (data[idx + 3] > 10) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
          }
        }
      }
    }
  }

  if (minY === -1 || minX > maxX) {
    throw new Error("No non-black visible logo pixels found in source image!");
  }

  console.log(`Clean logo bounds (excluding black stripes): x=[${minX}, ${maxX}], y=[${minY}, ${maxY}]`);
  const logoWidth = maxX - minX + 1;
  const logoHeight = maxY - minY + 1;
  
  // 2. Extract (trim) the clean logo to remove extra padding and black stripes
  const trimmedLogoBuffer = await sharp(sourceForegroundPath)
    .extract({ left: minX, top: minY, width: logoWidth, height: logoHeight })
    .toBuffer();

  const canvasSize = 1024;
  
  // 3. Generate adaptive icon-foreground.png (transparent background)
  // Scale logo to 90% of the canvas size to counteract the Android 16.7% inset
  // (90% * 66.6% = ~60% final logo size, perfect for circular and squircle safe zones)
  const fgScale = 0.90;
  const fgInnerSize = Math.round(canvasSize * fgScale);
  console.log(`Generating icon-foreground.png (transparent background, logo scaled to ${fgInnerSize}px)...`);
  
  const resizedFgLogo = await sharp(trimmedLogoBuffer)
    .resize(fgInnerSize, fgInnerSize, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .toBuffer();

  await sharp({
    create: {
      width: canvasSize,
      height: canvasSize,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 } // transparent
    }
  })
    .composite([{ input: resizedFgLogo, gravity: "center" }])
    .png()
    .toFile(path.join(assetsDir, "icon-foreground.png"));

  console.log("Saved assets/icon-foreground.png");

  // 4. Generate adaptive icon-background.png (solid white background)
  console.log("Generating icon-background.png (solid white background)...");
  await sharp({
    create: {
      width: canvasSize,
      height: canvasSize,
      channels: 4,
      background: { r: 255, g: 255, b: 255, alpha: 1 } // solid white
    }
  })
    .png()
    .toFile(path.join(assetsDir, "icon-background.png"));

  console.log("Saved assets/icon-background.png");

  // 5. Generate legacy logo.png (solid white background, padded to 75% for legacy circles)
  console.log("Generating legacy logo.png (solid white background, logo scaled to 75%)...");
  const legacyScale = 0.75;
  const legacyInnerSize = Math.round(canvasSize * legacyScale);
  
  const resizedLegacyLogo = await sharp(trimmedLogoBuffer)
    .resize(legacyInnerSize, legacyInnerSize, { fit: "contain", background: { r: 255, g: 255, b: 255, alpha: 0 } })
    .toBuffer();

  await sharp({
    create: {
      width: canvasSize,
      height: canvasSize,
      channels: 4,
      background: { r: 255, g: 255, b: 255, alpha: 1 } // solid white
    }
  })
    .composite([{ input: resizedLegacyLogo, gravity: "center" }])
    .png()
    .toFile(path.join(assetsDir, "logo.png"));

  console.log("Saved assets/logo.png");
  console.log("All source assets generated successfully!");
}

generatePerfectIcons().catch((err) => {
  console.error("Error generating assets:", err);
  process.exit(1);
});
