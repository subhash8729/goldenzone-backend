const db = require('../config/db');
const { logAdminAction } = require('./authController');

function slugify(text) {
  return text
    .toString()
    .toLowerCase()
    .trim()
    .replace(/[\s\W-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

// 1. Get active categories for public storefront
exports.getCategories = async (req, res, next) => {
  try {
    const categories = await db.query(
      `SELECT c.*,
              (SELECT COUNT(*)
               FROM products p
               WHERE p.category_id = c.id AND p.is_active = TRUE) AS product_count
       FROM categories c
       WHERE c.is_active = TRUE
       ORDER BY c.display_order ASC, c.name ASC`
    );

    return res.status(200).json({
      success: true,
      data: categories
    });
  } catch (error) {
    next(error);
  }
};

// 2. Get all categories for Admin (including inactive)
exports.getAllCategoriesAdmin = async (req, res, next) => {
  try {
    const categories = await db.query(
      `SELECT c.*,
              (SELECT COUNT(*)
               FROM products p
               WHERE p.category_id = c.id) AS total_products,
              (SELECT COUNT(*)
               FROM products p
               WHERE p.category_id = c.id AND p.is_active = TRUE) AS active_products
       FROM categories c
       ORDER BY c.display_order ASC, c.id ASC`
    );

    return res.status(200).json({
      success: true,
      data: categories
    });
  } catch (error) {
    next(error);
  }
};

// 3. Admin: Create Category
exports.createCategory = async (req, res, next) => {
  try {
    const { name, description, image_url, is_active = true, display_order = 0 } = req.body;

    if (!name || !name.trim()) {
      return res.status(400).json({ success: false, message: 'Category name is required' });
    }

    const slug = slugify(name);

    const existing = await db.query('SELECT id FROM categories WHERE slug = $1', [slug]);
    if (existing.length > 0) {
      return res.status(400).json({ success: false, message: 'A category with this name already exists' });
    }

    const inserted = await db.query(
      `INSERT INTO categories (name, slug, description, image_url, is_active, display_order)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id`,
      [name.trim(), slug, description || null, image_url || null, Boolean(is_active), parseInt(display_order, 10) || 0]
    );

    const categoryId = inserted[0].id;
    await logAdminAction(req.admin.id, 'CATEGORY_CREATED', 'CATEGORY', categoryId, { name });

    return res.status(201).json({
      success: true,
      message: 'Category created successfully',
      categoryId
    });
  } catch (error) {
    next(error);
  }
};

// 4. Admin: Update Category
exports.updateCategory = async (req, res, next) => {
  try {
    const categoryId = parseInt(req.params.id, 10);
    if (Number.isNaN(categoryId) || categoryId <= 0) {
      return res.status(404).json({ success: false, message: 'Category not found' });
    }

    const { name, description, image_url, is_active, display_order } = req.body;

    const existing = await db.query('SELECT * FROM categories WHERE id = $1', [categoryId]);
    if (existing.length === 0) {
      return res.status(404).json({ success: false, message: 'Category not found' });
    }

    const current = existing[0];
    const newName = (name && name.trim()) ? name.trim() : current.name;
    const newSlug = slugify(newName);

    const slugConflict = await db.query('SELECT id FROM categories WHERE slug = $1 AND id <> $2', [newSlug, categoryId]);
    if (slugConflict.length > 0) {
      return res.status(400).json({ success: false, message: 'A category with this name already exists' });
    }

    await db.query(
      `UPDATE categories
       SET name = $1,
           slug = $2,
           description = $3,
           image_url = $4,
           is_active = $5,
           display_order = $6
       WHERE id = $7`,
      [
        newName,
        newSlug,
        description !== undefined ? description : current.description,
        image_url !== undefined ? image_url : current.image_url,
        is_active !== undefined ? Boolean(is_active) : current.is_active,
        display_order !== undefined ? parseInt(display_order, 10) : current.display_order,
        categoryId
      ]
    );

    await logAdminAction(req.admin.id, 'CATEGORY_UPDATED', 'CATEGORY', categoryId, { name: newName });

    return res.status(200).json({
      success: true,
      message: 'Category updated successfully'
    });
  } catch (error) {
    next(error);
  }
};

// 5. Admin: Safe Delete Category (blocks if active products depend on it)
exports.deleteCategory = async (req, res, next) => {
  try {
    const categoryId = parseInt(req.params.id, 10);
    if (Number.isNaN(categoryId) || categoryId <= 0) {
      return res.status(404).json({ success: false, message: 'Category not found' });
    }

    const activeProducts = await db.query(
      `SELECT COUNT(*) AS count FROM products WHERE category_id = $1`,
      [categoryId]
    );

    if (activeProducts[0].count > 0) {
      return res.status(400).json({
        success: false,
        message: `Cannot delete category: ${activeProducts[0].count} product(s) are assigned to it. Please reassign or delete the products first, or deactivate the category instead.`
      });
    }

    await db.query('DELETE FROM categories WHERE id = $1', [categoryId]);
    await logAdminAction(req.admin.id, 'CATEGORY_DELETED', 'CATEGORY', categoryId);

    return res.status(200).json({
      success: true,
      message: 'Category deleted successfully'
    });
  } catch (error) {
    next(error);
  }
};
