const Category = require("../Models/categorymodel");
const MenuItem = require("../Models/menumodel");
const { isObjectId, fail, serverError, notFound } = require("../utils/http");
const { isConfigured, createUploadSignature, isTrustedImageUrl, deleteImage } = require("../utils/cloudinary");
const logger = require("../utils/logger");

// Every query below is scoped by req.restaurant.id (taken from the verified token,
// never from the request body or URL), so a restaurant can only touch its own data.

// @route   GET /api/menu/categories
const getCategories = async (req, res) => {
  try {
    const categories = await Category.find({ restaurant_id: req.restaurant.id }).sort("display_order createdAt");
    res.json({ success: true, data: categories });
  } catch (error) {
    serverError(res, error);
  }
};

// @route   POST /api/menu/categories
const createCategory = async (req, res) => {
  try {
    const { name, display_order, description, emoji_icon } = req.body;
    const last = await Category.findOne({ restaurant_id: req.restaurant.id }).sort("-display_order").select("display_order");
    const category = await Category.create({
      restaurant_id: req.restaurant.id,
      name,
      description,
      emoji_icon: emoji_icon || undefined,
      display_order: display_order ?? (last ? last.display_order + 1 : 0),
    });
    res.status(201).json({ success: true, message: "Category created successfully", data: category });
  } catch (error) {
    serverError(res, error);
  }
};

// @route   PUT /api/menu/categories/:id
const updateCategory = async (req, res) => {
  try {
    if (!isObjectId(req.params.id)) return notFound(res, "Category");
    const category = await Category.findOneAndUpdate(
      { _id: req.params.id, restaurant_id: req.restaurant.id },
      { $set: req.body },
      { new: true, runValidators: true }
    );
    if (!category) return notFound(res, "Category");
    res.json({ success: true, message: "Category updated successfully", data: category });
  } catch (error) {
    serverError(res, error);
  }
};

// @route   PUT /api/menu/categories/reorder   body: { order: [categoryId, ...] }
const reorderCategories = async (req, res) => {
  try {
    const { order } = req.body;
    await Category.bulkWrite(
      order.map((id, index) => ({
        updateOne: {
          filter: { _id: id, restaurant_id: req.restaurant.id },
          update: { $set: { display_order: index } },
        },
      }))
    );
    const categories = await Category.find({ restaurant_id: req.restaurant.id }).sort("display_order createdAt");
    res.json({ success: true, message: "Categories reordered", data: categories });
  } catch (error) {
    serverError(res, error);
  }
};

// @route   DELETE /api/menu/categories/:id
const deleteCategory = async (req, res) => {
  try {
    if (!isObjectId(req.params.id)) return notFound(res, "Category");
    const category = await Category.findOne({ _id: req.params.id, restaurant_id: req.restaurant.id });
    if (!category) return notFound(res, "Category");

    const itemCount = await MenuItem.countDocuments({ restaurant_id: req.restaurant.id, category_id: category._id });
    if (itemCount > 0) {
      return fail(
        res,
        409,
        "CATEGORY_NOT_EMPTY",
        `This category still has ${itemCount} menu item${itemCount === 1 ? "" : "s"}. Move or delete them first.`
      );
    }

    await category.deleteOne();
    res.json({ success: true, message: "Category deleted" });
  } catch (error) {
    serverError(res, error);
  }
};

// @route   GET /api/menu/items
const getMenuItems = async (req, res) => {
  try {
    const items = await MenuItem.find({ restaurant_id: req.restaurant.id })
      .sort("display_order name")
      .populate("category_id", "name");
    res.json({ success: true, data: { items } });
  } catch (error) {
    serverError(res, error);
  }
};

// A category id from the client is only trusted if it belongs to the same restaurant.
const categoryBelongsToRestaurant = (categoryId, restaurantId) =>
  Category.exists({ _id: categoryId, restaurant_id: restaurantId });

// Deletes a photo from Cloudinary unless another of this restaurant's items still shows it.
// Runs in the background: callers don't await it, and it never throws.
const removeImageIfUnused = async (url, restaurantId) => {
  try {
    if (await MenuItem.exists({ restaurant_id: restaurantId, image_url: url })) return;
    await deleteImage(url, restaurantId);
  } catch (error) {
    logger.warn(`Image clean-up skipped: ${error.message}`);
  }
};

const invalidImage = (res) =>
  fail(res, 400, "INVALID_IMAGE", "That image was not uploaded through Scan2Dine. Please upload the photo again.");

// @route   GET /api/menu/upload-signature
const getUploadSignature = (req, res) => {
  if (!isConfigured()) {
    return fail(res, 503, "UPLOADS_NOT_CONFIGURED", "Photo uploads are not set up on this server yet.");
  }
  res.json({ success: true, data: createUploadSignature(req.restaurant.id) });
};

// @route   POST /api/menu/items
const createMenuItem = async (req, res) => {
  try {
    if (!(await categoryBelongsToRestaurant(req.body.category_id, req.restaurant.id))) {
      return fail(res, 400, "INVALID_CATEGORY", "That category does not exist");
    }
    if (!isTrustedImageUrl(req.body.image_url, req.restaurant.id)) return invalidImage(res);

    const menuItem = await MenuItem.create({ ...req.body, restaurant_id: req.restaurant.id });
    res.status(201).json({ success: true, message: "Menu item created successfully", data: menuItem });
  } catch (error) {
    serverError(res, error);
  }
};

// @route   PUT /api/menu/items/:id
const updateMenuItem = async (req, res) => {
  try {
    if (!isObjectId(req.params.id)) return notFound(res, "Menu item");

    if (req.body.category_id && !(await categoryBelongsToRestaurant(req.body.category_id, req.restaurant.id))) {
      return fail(res, 400, "INVALID_CATEGORY", "That category does not exist");
    }

    const changingImage = "image_url" in req.body;
    if (changingImage && !isTrustedImageUrl(req.body.image_url, req.restaurant.id)) return invalidImage(res);

    // When the photo changes, ask for the document as it was *before* the update: that is the only
    // atomic way to know which photo this edit replaced, even when two edits race.
    const query = MenuItem.findOneAndUpdate(
      { _id: req.params.id, restaurant_id: req.restaurant.id },
      { $set: req.body },
      { new: !changingImage, runValidators: true }
    );
    const result = await (changingImage ? query.select("image_url") : query.populate("category_id", "name"));
    if (!result) return notFound(res, "Menu item");

    let menuItem = result;
    if (changingImage) {
      if (result.image_url && result.image_url !== req.body.image_url) {
        removeImageIfUnused(result.image_url, req.restaurant.id);
      }
      menuItem = await MenuItem.findById(result._id).populate("category_id", "name");
    }

    res.json({ success: true, message: "Menu item updated successfully", data: menuItem });
  } catch (error) {
    serverError(res, error);
  }
};

// @route   DELETE /api/menu/items/:id
const deleteMenuItem = async (req, res) => {
  try {
    if (!isObjectId(req.params.id)) return notFound(res, "Menu item");
    const menuItem = await MenuItem.findOneAndDelete({ _id: req.params.id, restaurant_id: req.restaurant.id });
    if (!menuItem) return notFound(res, "Menu item");
    if (menuItem.image_url) removeImageIfUnused(menuItem.image_url, req.restaurant.id);
    res.json({ success: true, message: "Menu item deleted" });
  } catch (error) {
    serverError(res, error);
  }
};

module.exports = {
  getCategories,
  createCategory,
  updateCategory,
  reorderCategories,
  deleteCategory,
  getUploadSignature,
  getMenuItems,
  createMenuItem,
  updateMenuItem,
  deleteMenuItem,
};
