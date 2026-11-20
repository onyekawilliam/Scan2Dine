// Deletes menu photos that were uploaded to Cloudinary but are not used by any menu item
// (for example, an owner picked a photo and then closed the form without saving).
//
//   node scripts/cleanup-images.js            -> lists what would be deleted (dry run)
//   node scripts/cleanup-images.js --delete   -> actually deletes
//
// Photos younger than 24 hours are always kept, so an upload whose form is still open is never removed.
// Safe to run from a daily cron job (for example a Render cron job running `npm run cleanup:images -- --delete`).
const dotenv = require("dotenv");
dotenv.config();

const mongoose = require("mongoose");
const MenuItem = require("../Models/menumodel");
const { isConfigured, listMenuImages, deleteImagesById, publicIdFromUrl } = require("../utils/cloudinary");

const MIN_AGE_MS = 24 * 60 * 60 * 1000;

(async () => {
  if (!isConfigured()) {
    console.log("Cloudinary is not configured; nothing to clean up.");
    return;
  }
  const doDelete = process.argv.includes("--delete");

  await mongoose.connect(process.env.MONGO_URI || process.env.MONGO_URL || "mongodb://localhost:27017/scan2dine");

  const inUse = new Set();
  const items = await MenuItem.find({ image_url: { $nin: [null, ""] } }).select("image_url").lean();
  for (const item of items) {
    const id = publicIdFromUrl(item.image_url);
    if (id) inUse.add(id);
  }

  const cutoff = Date.now() - MIN_AGE_MS;
  const orphans = (await listMenuImages())
    .filter((img) => !inUse.has(img.public_id) && new Date(img.created_at).getTime() < cutoff)
    .map((img) => img.public_id);

  console.log(`${items.length} items with photos, ${orphans.length} unused photo(s) older than 24h.`);
  orphans.forEach((id) => console.log(`  ${id}`));

  if (doDelete && orphans.length) {
    await deleteImagesById(orphans);
    console.log(`Deleted ${orphans.length} photo(s).`);
  } else if (orphans.length) {
    console.log("Dry run: re-run with --delete to remove them.");
  }
})()
  .catch((error) => {
    console.error("Clean-up failed:", error.message);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
