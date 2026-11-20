const cloudinary = require("cloudinary").v2;
const logger = require("./logger");

const settings = () => ({
  cloudName: process.env.CLOUDINARY_CLOUD_NAME,
  apiKey: process.env.CLOUDINARY_API_KEY,
  apiSecret: process.env.CLOUDINARY_API_SECRET,
});

const isConfigured = () => {
  const { cloudName, apiKey, apiSecret } = settings();
  return Boolean(cloudName && apiKey && apiSecret);
};

// Configure the SDK once, the first time it is needed (dotenv may load after this module is required).
let sdkReady = false;
const sdk = () => {
  if (!sdkReady) {
    const { cloudName, apiKey, apiSecret } = settings();
    cloudinary.config({ cloud_name: cloudName, api_key: apiKey, api_secret: apiSecret, secure: true });
    sdkReady = true;
  }
  return cloudinary;
};

const ROOT_FOLDER = "scan2dine/menu";

// Every restaurant uploads into its own folder, chosen by the server (never by the client).
const folderFor = (restaurantId) => `${ROOT_FOLDER}/${restaurantId}`;

// Signed uploads: the browser sends the photo straight to Cloudinary using a signature made here,
// so the API secret never reaches the browser and big files never pass through this server.
// The incoming transformation shrinks anything larger than 1600px before Cloudinary stores it,
// which caps how much storage a single upload can use.
const createUploadSignature = (restaurantId) => {
  const { cloudName, apiKey, apiSecret } = settings();
  const params = {
    timestamp: Math.round(Date.now() / 1000),
    folder: folderFor(restaurantId),
    allowed_formats: "jpg,jpeg,png,webp",
    transformation: "c_limit,w_1600,h_1600",
  };
  const signature = cloudinary.utils.api_sign_request(params, apiSecret);
  return { cloud_name: cloudName, api_key: apiKey, signature, ...params };
};

const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Matches exactly the secure_url Cloudinary returns for an upload into this restaurant's folder:
//   https://res.cloudinary.com/<cloud>/image/upload/v1700000000/scan2dine/menu/<restaurant>/<id>.jpg
// Anchored at both ends, with no query string, fragment, extra path segments or "..".
const trustedUrlPattern = (cloudName, restaurantId) =>
  new RegExp(
    `^https://res\\.cloudinary\\.com/${escapeRegex(cloudName)}/image/upload/(?:v\\d+/)?` +
      `(${escapeRegex(folderFor(restaurantId))}/[A-Za-z0-9_-]+)\\.(?:jpe?g|png|webp)$`
  );

// An image address is accepted only if it points at this restaurant's own Cloudinary folder.
// This stops owners saving arbitrary URLs (tracking pixels, other tenants' photos, other sites).
const isTrustedImageUrl = (url, restaurantId) => {
  if (url === "" || url === undefined || url === null) return true;
  const { cloudName } = settings();
  if (!cloudName || typeof url !== "string") return false;
  return trustedUrlPattern(cloudName, restaurantId).test(url);
};

// "https://res.cloudinary.com/x/image/upload/v1/scan2dine/menu/abc/pic.jpg" -> "scan2dine/menu/abc/pic"
// Ignores any query string or fragment. Returns null for anything that is not one of our uploads.
const publicIdFromUrl = (url) => {
  if (typeof url !== "string") return null;
  const match = url.match(/\/image\/upload\/(?:v\d+\/)?(scan2dine\/menu\/[^/?#]+\/[^/?#.]+)\.[A-Za-z0-9]+(?:[?#].*)?$/);
  return match ? match[1] : null;
};

// Best effort: a failed clean-up must never fail the request that triggered it.
// Only deletes images inside the given restaurant's own folder.
const deleteImage = async (url, restaurantId) => {
  try {
    if (!url || !isConfigured() || !isTrustedImageUrl(url, restaurantId)) return;
    const publicId = publicIdFromUrl(url);
    if (!publicId) return;
    await sdk().uploader.destroy(publicId, { invalidate: true });
  } catch (error) {
    logger.warn(`Could not delete image from Cloudinary: ${error.message}`);
  }
};

// Lists every uploaded menu photo (public_id and created_at), following Cloudinary's pagination.
const listMenuImages = async () => {
  const images = [];
  let next_cursor;
  do {
    const page = await sdk().api.resources({ type: "upload", prefix: `${ROOT_FOLDER}/`, max_results: 500, next_cursor });
    images.push(...page.resources.map((r) => ({ public_id: r.public_id, created_at: r.created_at })));
    next_cursor = page.next_cursor;
  } while (next_cursor);
  return images;
};

// Deletes the given public IDs, 100 at a time (Cloudinary's per-call limit).
const deleteImagesById = async (publicIds) => {
  for (let i = 0; i < publicIds.length; i += 100) {
    await sdk().api.delete_resources(publicIds.slice(i, i + 100), { invalidate: true });
  }
};

module.exports = {
  isConfigured,
  createUploadSignature,
  isTrustedImageUrl,
  deleteImage,
  folderFor,
  publicIdFromUrl,
  listMenuImages,
  deleteImagesById,
};
