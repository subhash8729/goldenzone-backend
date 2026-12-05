const db = require('../config/db');
const { logAdminAction } = require('./authController');

function calculateDiscount(regularPrice, discountedPrice) {
  const reg = parseFloat(regularPrice);
  const disc = parseFloat(discountedPrice);
  if (isNaN(reg) || isNaN(disc) || reg <= 0 || disc >= reg) {
    return 0;
  }
  return Math.round(((reg - disc) / reg) * 100);
}

function generateSku(categoryName, id) {
  const prefix = (categoryName || 'GEN').substring(0, 3).toUpperCase();
  const randomSuffix = Math.floor(100 + Math.random() * 900);
  return `KAL-${prefix}-${id || randomSuffix}`;
}

function slugify(text) {
  return text
    .toString()
    .toLowerCase()
    .trim()
    .replace(/[\s\W-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

// ----------------------------------------------------
// PUBLIC PRODUCT ENDPOINTS
// ----------------------------------------------------

// 1. Get products list (filtered, sorted, paginated)
exports.getProducts = async (req, res, next) => {
  try {
    const {
      category,
      search,
      min_price,
      max_price,
      is_recommended,
      is_bestseller,
      is_new_arrival,
      sort,
      page = 1,
      limit = 20
    } = req.query;

    const pageNumber = Math.max(1, parseInt(page, 10) || 1);
    const pageSize = Math.min(100, Math.max(1, parseInt(limit, 10) || 20));
    const offset = (pageNumber - 1) * pageSize;
    const params = [];
    const countParams = [];

    let whereSql = `WHERE p.is_active = TRUE`;

    if (category) {
      const catStr = String(category).trim();
      if (/^\d+$/.test(catStr)) {
        const slugIdx = params.length + 1;
        const idIdx = params.length + 2;
        whereSql += ` AND (c.slug = $${slugIdx} OR c.id = $${idIdx})`;
        params.push(catStr, parseInt(catStr, 10));
        countParams.push(catStr, parseInt(catStr, 10));
      } else {
        const slugIdx = params.length + 1;
        whereSql += ` AND c.slug = $${slugIdx}`;
        params.push(catStr);
        countParams.push(catStr);
      }
    }

    if (search && search.trim()) {
      const searchTerm = `%${search.trim()}%`;
      const termIdx = params.length + 1;
      whereSql += ` AND (p.name ILIKE $${termIdx} OR p.sku ILIKE $${termIdx} OR p.tags ILIKE $${termIdx})`;
      params.push(searchTerm);
      countParams.push(searchTerm);
    }

    if (min_price) {
      const minVal = parseFloat(min_price);
      if (!isNaN(minVal)) {
        const idx = params.length + 1;
        whereSql += ` AND p.discounted_price >= $${idx}`;
        params.push(minVal);
        countParams.push(minVal);
      }
    }

    if (max_price) {
      const maxVal = parseFloat(max_price);
      if (!isNaN(maxVal)) {
        const idx = params.length + 1;
        whereSql += ` AND p.discounted_price <= $${idx}`;
        params.push(maxVal);
        countParams.push(maxVal);
      }
    }

    if (is_recommended === 'true' || is_recommended === '1') {
      whereSql += ` AND p.is_recommended = TRUE`;
    }

    if (is_bestseller === 'true' || is_bestseller === '1') {
      whereSql += ` AND p.is_bestseller = TRUE`;
    }

    if (is_new_arrival === 'true' || is_new_arrival === '1') {
      whereSql += ` AND p.is_new_arrival = TRUE`;
    }

    let orderSql = `ORDER BY p.id DESC`;
    if (sort === 'price_asc') {
      orderSql = `ORDER BY p.discounted_price ASC`;
    } else if (sort === 'price_desc') {
      orderSql = `ORDER BY p.discounted_price DESC`;
    } else if (sort === 'newest') {
      orderSql = `ORDER BY p.created_at DESC`;
    } else if (sort === 'popular') {
      orderSql = `ORDER BY p.is_bestseller DESC, p.id DESC`;
    }

    const totalCountRows = await db.query(
      `SELECT COUNT(*) AS total
       FROM products p
       LEFT JOIN categories c ON p.category_id = c.id
       ${whereSql}`,
      countParams
    );
    const totalItems = totalCountRows[0].total;

    const limitIdx = params.length + 1;
    const offsetIdx = params.length + 2;

    const products = await db.query(
      `SELECT p.*, c.name AS category_name, c.slug AS category_slug,
              (SELECT pi.image_url
               FROM product_images pi
               WHERE pi.product_id = p.id
               ORDER BY pi.image_order ASC, pi.id ASC
               LIMIT 1) AS primary_image
       FROM products p
       LEFT JOIN categories c ON p.category_id = c.id
       ${whereSql}
       ${orderSql}
       LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
      [...params, pageSize, offset]
    );

    const formattedProducts = products.map((prod) => ({
      ...prod,
      regular_price: parseFloat(prod.regular_price),
      discounted_price: parseFloat(prod.discounted_price),
      discount_percentage: calculateDiscount(prod.regular_price, prod.discounted_price),
      is_out_of_stock: Boolean(prod.is_out_of_stock),
      is_recommended: Boolean(prod.is_recommended),
      is_bestseller: Boolean(prod.is_bestseller),
      is_new_arrival: Boolean(prod.is_new_arrival)
    }));

    return res.status(200).json({
      success: true,
      data: formattedProducts,
      pagination: {
        page: pageNumber,
        limit: pageSize,
        totalItems,
        totalPages: Math.ceil(totalItems / pageSize)
      }
    });
  } catch (error) {
    next(error);
  }
};

// 2. Get single product detail by slug or ID
exports.getProductDetail = async (req, res, next) => {
  try {
    const { identifier } = req.params;
    const idStr = String(identifier || '').trim();
    const isNumeric = /^\d+$/.test(idStr);

    const products = isNumeric
      ? await db.query(
          `SELECT p.*, c.name AS category_name, c.slug AS category_slug
           FROM products p
           LEFT JOIN categories c ON p.category_id = c.id
           WHERE (p.slug = $1 OR p.id = $2) AND p.is_active = TRUE
           LIMIT 1`,
          [idStr, parseInt(idStr, 10)]
        )
      : await db.query(
          `SELECT p.*, c.name AS category_name, c.slug AS category_slug
           FROM products p
           LEFT JOIN categories c ON p.category_id = c.id
           WHERE p.slug = $1 AND p.is_active = TRUE
           LIMIT 1`,
          [idStr]
        );

    if (products.length === 0) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }

    const product = products[0];

    const images = await db.query(
      `SELECT id, image_url, image_order
       FROM product_images
       WHERE product_id = $1
       ORDER BY image_order ASC, id ASC`,
      [product.id]
    );

    const reviews = await db.query(
      `SELECT id, customer_name, rating, review_text, image_url, created_at
       FROM reviews
       WHERE product_id = $1 AND is_approved = TRUE
       ORDER BY id DESC`,
      [product.id]
    );

    const related = await db.query(
      `SELECT p.id, p.name, p.slug, p.regular_price, p.discounted_price, p.is_out_of_stock,
              (SELECT pi.image_url
               FROM product_images pi
               WHERE pi.product_id = p.id
               ORDER BY pi.image_order ASC, pi.id ASC
               LIMIT 1) AS primary_image
       FROM products p
       WHERE p.category_id = $1 AND p.id <> $2 AND p.is_active = TRUE
       LIMIT 8`,
      [product.category_id, product.id]
    );

    const formattedProduct = {
      ...product,
      regular_price: parseFloat(product.regular_price),
      discounted_price: parseFloat(product.discounted_price),
      discount_percentage: calculateDiscount(product.regular_price, product.discounted_price),
      is_out_of_stock: Boolean(product.is_out_of_stock),
      is_recommended: Boolean(product.is_recommended),
      is_bestseller: Boolean(product.is_bestseller),
      is_new_arrival: Boolean(product.is_new_arrival),
      images: images.map((img) => img.image_url),
      image_records: images,
      reviews,
      review_count: reviews.length,
      average_rating: reviews.length > 0
        ? (reviews.reduce((acc, r) => acc + r.rating, 0) / reviews.length).toFixed(1)
        : '4.9',
      related: related.map((r) => ({
        ...r,
        regular_price: parseFloat(r.regular_price),
        discounted_price: parseFloat(r.discounted_price),
        discount_percentage: calculateDiscount(r.regular_price, r.discounted_price)
      }))
    };

    return res.status(200).json({
      success: true,
      product: formattedProduct
    });
  } catch (error) {
    next(error);
  }
};

// ----------------------------------------------------
// ADMIN PRODUCT CRUD ENDPOINTS
// ----------------------------------------------------

// 1. Admin: Get all products (including inactive and out of stock)
exports.getAdminProducts = async (req, res, next) => {
  try {
    const { category_id, is_out_of_stock, is_recommended, is_bestseller, is_active, search, page = 1, limit = 50 } = req.query;

    const pageNumber = Math.max(1, parseInt(page, 10) || 1);
    const pageSize = Math.min(100, Math.max(1, parseInt(limit, 10) || 50));
    const offset = (pageNumber - 1) * pageSize;
    const params = [];
    const countParams = [];

    let whereSql = `WHERE 1=1`;

    if (category_id) {
      const catIdNum = parseInt(category_id, 10);
      if (!Number.isNaN(catIdNum)) {
        const idx = params.length + 1;
        whereSql += ` AND p.category_id = $${idx}`;
        params.push(catIdNum);
        countParams.push(catIdNum);
      }
    }

    if (is_out_of_stock !== undefined && is_out_of_stock !== '') {
      const idx = params.length + 1;
      const val = is_out_of_stock === 'true' || is_out_of_stock === '1';
      whereSql += ` AND p.is_out_of_stock = $${idx}`;
      params.push(val);
      countParams.push(val);
    }

    if (is_recommended !== undefined && is_recommended !== '') {
      const idx = params.length + 1;
      const val = is_recommended === 'true' || is_recommended === '1';
      whereSql += ` AND p.is_recommended = $${idx}`;
      params.push(val);
      countParams.push(val);
    }

    if (is_bestseller !== undefined && is_bestseller !== '') {
      const idx = params.length + 1;
      const val = is_bestseller === 'true' || is_bestseller === '1';
      whereSql += ` AND p.is_bestseller = $${idx}`;
      params.push(val);
      countParams.push(val);
    }

    if (is_active !== undefined && is_active !== '') {
      const idx = params.length + 1;
      const val = is_active === 'true' || is_active === '1';
      whereSql += ` AND p.is_active = $${idx}`;
      params.push(val);
      countParams.push(val);
    }

    if (search && search.trim()) {
      const searchTerm = `%${search.trim()}%`;
      const idx = params.length + 1;
      whereSql += ` AND (p.name ILIKE $${idx} OR p.sku ILIKE $${idx} OR p.tags ILIKE $${idx})`;
      params.push(searchTerm);
      countParams.push(searchTerm);
    }

    const totalCountRows = await db.query(
      `SELECT COUNT(*) AS total FROM products p ${whereSql}`,
      countParams
    );
    const totalItems = totalCountRows[0].total;

    const limitIdx = params.length + 1;
    const offsetIdx = params.length + 2;

    const products = await db.query(
      `SELECT p.*, c.name AS category_name,
              (SELECT pi.image_url
               FROM product_images pi
               WHERE pi.product_id = p.id
               ORDER BY pi.image_order ASC, pi.id ASC
               LIMIT 1) AS primary_image,
              (SELECT COUNT(*)
               FROM product_images pi
               WHERE pi.product_id = p.id) AS image_count
       FROM products p
       LEFT JOIN categories c ON p.category_id = c.id
       ${whereSql}
       ORDER BY p.id DESC
       LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
      [...params, pageSize, offset]
    );

    const productIds = products.map((p) => p.id);
    const imagesByProductId = {};
    if (productIds.length > 0) {
      const allImages = await db.query(
        `SELECT id, product_id, image_url, image_order
         FROM product_images
         WHERE product_id = ANY($1::int[])
         ORDER BY image_order ASC, id ASC`,
        [productIds]
      );
      for (const img of allImages) {
        if (!imagesByProductId[img.product_id]) {
          imagesByProductId[img.product_id] = [];
        }
        imagesByProductId[img.product_id].push({
          id: img.id,
          product_id: img.product_id,
          image_url: img.image_url,
          image_order: img.image_order,
          is_primary: imagesByProductId[img.product_id].length === 0
        });
      }
    }

    const formatted = products.map((p) => {
      const prodImages = imagesByProductId[p.id] || [];
      return {
        ...p,
        regular_price: parseFloat(p.regular_price),
        discounted_price: parseFloat(p.discounted_price),
        discount_percentage: calculateDiscount(p.regular_price, p.discounted_price),
        is_out_of_stock: Boolean(p.is_out_of_stock),
        is_recommended: Boolean(p.is_recommended),
        is_bestseller: Boolean(p.is_bestseller),
        is_new_arrival: Boolean(p.is_new_arrival),
        is_active: Boolean(p.is_active),
        images: prodImages,
        image_count: prodImages.length,
        primary_image: prodImages[0]?.image_url || p.primary_image || null
      };
    });

    return res.status(200).json({
      success: true,
      data: formatted,
      pagination: {
        page: pageNumber,
        limit: pageSize,
        totalItems,
        totalPages: Math.ceil(totalItems / pageSize)
      }
    });
  } catch (error) {
    next(error);
  }
};

// 2. Admin: Create new product with up to 10 images
exports.createProduct = async (req, res, next) => {
  try {
    const {
      name,
      category_id,
      description,
      regular_price,
      discounted_price,
      is_recommended = false,
      is_bestseller = false,
      is_new_arrival = false,
      is_out_of_stock = false,
      is_active = true,
      tags = '',
      images = []
    } = req.body;

    if (!name || !name.trim()) {
      return res.status(400).json({ success: false, message: 'Product name is required' });
    }

    const targetCategoryId = parseInt(category_id, 10);
    if (!category_id || Number.isNaN(targetCategoryId) || targetCategoryId <= 0) {
      return res.status(400).json({ success: false, message: 'Category is required' });
    }

    const regPrice = parseFloat(regular_price);
    const discPrice = parseFloat(discounted_price);

    if (isNaN(regPrice) || regPrice <= 0) {
      return res.status(400).json({ success: false, message: 'Regular price must be a positive number' });
    }

    if (isNaN(discPrice) || discPrice <= 0) {
      return res.status(400).json({ success: false, message: 'Discounted price must be a positive number' });
    }

    if (discPrice > regPrice) {
      return res.status(400).json({ success: false, message: 'Discounted price cannot be greater than regular price' });
    }

    const validImages = (Array.isArray(images) ? images : [])
      .map((url) => (typeof url === 'string' ? url.trim() : ''))
      .filter((url) => url.length > 0 && /^https?:\/\//i.test(url))
      .slice(0, 10);

    if (validImages.length === 0) {
      return res.status(400).json({ success: false, message: 'At least one valid product image URL is required' });
    }

    const categories = await db.query('SELECT name FROM categories WHERE id = $1', [targetCategoryId]);
    if (categories.length === 0) {
      return res.status(400).json({ success: false, message: 'Invalid category selected' });
    }

    const categoryName = categories[0].name;
    const baseSlug = slugify(name);
    const uniqueSlug = req.body.slug && req.body.slug.trim()
      ? req.body.slug.trim()
      : `${baseSlug}-${Date.now().toString().slice(-4)}`;
    const sku = req.body.sku && req.body.sku.trim() ? req.body.sku.trim() : generateSku(categoryName);

    const skuConflict = await db.query('SELECT id FROM products WHERE sku = $1', [sku]);
    if (skuConflict.length > 0) {
      return res.status(400).json({ success: false, message: 'This SKU is already in use.' });
    }

    const result = await db.withTransaction(async (conn) => {
      const { rows: prodInsert } = await conn.query(
        `INSERT INTO products (
          sku, name, slug, category_id, description, regular_price, discounted_price,
          is_recommended, is_bestseller, is_new_arrival, is_out_of_stock, is_active, tags
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
        RETURNING id`,
        [
          sku,
          name.trim(),
          uniqueSlug,
          targetCategoryId,
          description || '',
          regPrice,
          discPrice,
          Boolean(is_recommended),
          Boolean(is_bestseller),
          Boolean(is_new_arrival),
          Boolean(is_out_of_stock),
          Boolean(is_active),
          tags || ''
        ]
      );

      const productId = prodInsert[0].id;

      for (let i = 0; i < validImages.length; i++) {
        await conn.query(
          `INSERT INTO product_images (product_id, image_url, image_order) VALUES ($1, $2, $3)`,
          [productId, validImages[i], i + 1]
        );
      }

      return productId;
    });

    await logAdminAction(req.admin.id, 'PRODUCT_CREATED', 'PRODUCT', result, { name, sku });

    return res.status(201).json({
      success: true,
      message: 'Product created successfully',
      productId: result,
      sku
    });
  } catch (error) {
    next(error);
  }
};

// 3. Admin: Update product details
exports.updateProduct = async (req, res, next) => {
  try {
    const productId = parseInt(req.params.id, 10);
    if (Number.isNaN(productId) || productId <= 0) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }

    const {
      name,
      category_id,
      description,
      regular_price,
      discounted_price,
      is_recommended,
      is_bestseller,
      is_new_arrival,
      is_out_of_stock,
      is_active,
      tags,
      images
    } = req.body;

    const existing = await db.query('SELECT * FROM products WHERE id = $1', [productId]);
    if (existing.length === 0) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }

    const current = existing[0];
    const regPrice = parseFloat(regular_price !== undefined ? regular_price : current.regular_price);
    const discPrice = parseFloat(discounted_price !== undefined ? discounted_price : current.discounted_price);

    const updatedName = (name && name.trim()) ? name.trim() : current.name;
    const targetCategoryId = category_id !== undefined ? parseInt(category_id, 10) : current.category_id;

    if (Number.isNaN(targetCategoryId) || targetCategoryId <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid category selected' });
    }

    const categories = await db.query('SELECT id FROM categories WHERE id = $1', [targetCategoryId]);
    if (categories.length === 0) {
      return res.status(400).json({ success: false, message: 'Invalid category selected' });
    }

    if (isNaN(regPrice) || regPrice <= 0 || isNaN(discPrice) || discPrice <= 0) {
      return res.status(400).json({ success: false, message: 'Valid positive prices are required' });
    }

    if (discPrice > regPrice) {
      return res.status(400).json({ success: false, message: 'Discounted price cannot be greater than regular price' });
    }

    const recVal = is_recommended !== undefined ? Boolean(is_recommended) : Boolean(current.is_recommended);
    const bestVal = is_bestseller !== undefined ? Boolean(is_bestseller) : Boolean(current.is_bestseller);
    const newArrivalVal = is_new_arrival !== undefined ? Boolean(is_new_arrival) : Boolean(current.is_new_arrival);
    const outOfStockVal = is_out_of_stock !== undefined ? Boolean(is_out_of_stock) : Boolean(current.is_out_of_stock);
    const activeVal = is_active !== undefined ? Boolean(is_active) : Boolean(current.is_active);

    let validImages = null;
    if (Array.isArray(images) && images.length > 0) {
      validImages = images
        .map((url) => (typeof url === 'string' ? url.trim() : ''))
        .filter((url) => url.length > 0 && /^https?:\/\//i.test(url))
        .slice(0, 10);
    }

    await db.withTransaction(async (conn) => {
      await conn.query(
        `UPDATE products
         SET name = $1,
             category_id = $2,
             description = $3,
             regular_price = $4,
             discounted_price = $5,
             is_recommended = $6,
             is_bestseller = $7,
             is_new_arrival = $8,
             is_out_of_stock = $9,
             is_active = $10,
             tags = $11
         WHERE id = $12`,
        [
          updatedName,
          targetCategoryId,
          description !== undefined ? description : current.description,
          regPrice,
          discPrice,
          recVal,
          bestVal,
          newArrivalVal,
          outOfStockVal,
          activeVal,
          tags !== undefined ? tags : current.tags,
          productId
        ]
      );

      if (validImages && validImages.length > 0) {
        await conn.query('DELETE FROM product_images WHERE product_id = $1', [productId]);
        for (let i = 0; i < validImages.length; i++) {
          await conn.query(
            'INSERT INTO product_images (product_id, image_url, image_order) VALUES ($1, $2, $3)',
            [productId, validImages[i], i + 1]
          );
        }
      }
    });

    await logAdminAction(req.admin.id, 'PRODUCT_UPDATED', 'PRODUCT', productId, { name: updatedName });

    return res.status(200).json({
      success: true,
      message: 'Product updated successfully'
    });
  } catch (error) {
    next(error);
  }
};

// 4. Admin: Permanently delete product
exports.deleteProduct = async (req, res, next) => {
  try {
    const productId = parseInt(req.params.id, 10);
    if (Number.isNaN(productId) || productId <= 0) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }

    const existing = await db.query('SELECT name FROM products WHERE id = $1', [productId]);
    if (existing.length === 0) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }

    await db.withTransaction(async (conn) => {
      await conn.query('UPDATE order_items SET product_id = NULL WHERE product_id = $1', [productId]);
      await conn.query('DELETE FROM product_images WHERE product_id = $1', [productId]);
      await conn.query('DELETE FROM reviews WHERE product_id = $1', [productId]);
      await conn.query('DELETE FROM products WHERE id = $1', [productId]);
    });

    await logAdminAction(req.admin.id, 'PRODUCT_DELETED', 'PRODUCT', productId, { name: existing[0].name });

    return res.status(200).json({
      success: true,
      message: 'Product permanently deleted successfully'
    });
  } catch (error) {
    next(error);
  }
};

// 5. Admin: Quick toggle status (Out of stock, recommended, bestseller, active)
exports.toggleProductFlag = async (req, res, next) => {
  try {
    const productId = parseInt(req.params.id, 10);
    if (Number.isNaN(productId) || productId <= 0) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }

    const { field, value } = req.body;

    const allowedFields = ['is_out_of_stock', 'is_recommended', 'is_bestseller', 'is_new_arrival', 'is_active'];
    if (!allowedFields.includes(field)) {
      return res.status(400).json({ success: false, message: 'Invalid toggle field' });
    }

    const existing = await db.query('SELECT id FROM products WHERE id = $1', [productId]);
    if (existing.length === 0) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }

    const boolVal = Boolean(value);
    await db.query(`UPDATE products SET ${field} = $1 WHERE id = $2`, [boolVal, productId]);

    await logAdminAction(req.admin.id, 'PRODUCT_FLAG_TOGGLED', 'PRODUCT', productId, { field, value: boolVal });

    return res.status(200).json({
      success: true,
      message: `Product ${field} updated successfully`,
      field,
      value: boolVal
    });
  } catch (error) {
    next(error);
  }
};

// 6. Admin: Get all images for a specific product
exports.getProductImages = async (req, res, next) => {
  try {
    const productId = parseInt(req.params.id, 10);
    if (Number.isNaN(productId) || productId <= 0) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }

    const existing = await db.query('SELECT id, name, sku FROM products WHERE id = $1', [productId]);
    if (existing.length === 0) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }

    const images = await db.query(
      `SELECT id, product_id, image_url, image_order, created_at
       FROM product_images
       WHERE product_id = $1
       ORDER BY image_order ASC, id ASC`,
      [productId]
    );

    const formattedImages = images.map((img, idx) => ({
      ...img,
      is_primary: idx === 0
    }));

    return res.status(200).json({
      success: true,
      product: existing[0],
      count: formattedImages.length,
      images: formattedImages
    });
  } catch (error) {
    next(error);
  }
};

// 7. Admin: Add an image to a product
exports.addProductImage = async (req, res, next) => {
  try {
    const productId = parseInt(req.params.id, 10);
    if (Number.isNaN(productId) || productId <= 0) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }

    const { image_url } = req.body;

    if (!image_url || typeof image_url !== 'string' || !image_url.trim()) {
      return res.status(400).json({ success: false, message: 'Valid image URL is required' });
    }

    const trimmedUrl = image_url.trim();
    if (trimmedUrl.length > 500) {
      return res.status(400).json({ success: false, message: 'Image URL is too long (maximum 500 characters)' });
    }

    if (!/^https?:\/\//i.test(trimmedUrl) && !trimmedUrl.startsWith('/')) {
      return res.status(400).json({ success: false, message: 'Image URL must start with http:// or https:// or /' });
    }

    const existing = await db.query('SELECT id, name FROM products WHERE id = $1', [productId]);
    if (existing.length === 0) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }

    const countRows = await db.query('SELECT COUNT(*) AS total FROM product_images WHERE product_id = $1', [productId]);
    if (countRows[0].total >= 10) {
      return res.status(400).json({ success: false, message: 'Product already has the maximum of 10 images' });
    }

    const maxOrderRows = await db.query(
      'SELECT COALESCE(MAX(image_order), 0) AS max_order FROM product_images WHERE product_id = $1',
      [productId]
    );
    const nextOrder = (maxOrderRows[0]?.max_order || 0) + 1;

    const inserted = await db.query(
      'INSERT INTO product_images (product_id, image_url, image_order) VALUES ($1, $2, $3) RETURNING id',
      [productId, trimmedUrl, nextOrder]
    );

    const imageId = inserted[0].id;

    await logAdminAction(req.admin.id, 'PRODUCT_IMAGE_ADDED', 'PRODUCT', productId, {
      product_name: existing[0].name,
      image_id: imageId,
      image_url: trimmedUrl
    });

    return res.status(201).json({
      success: true,
      message: 'Product image added successfully',
      image: {
        id: imageId,
        product_id: productId,
        image_url: trimmedUrl,
        image_order: nextOrder,
        is_primary: countRows[0].total === 0
      }
    });
  } catch (error) {
    next(error);
  }
};

// 8. Admin: Delete an individual product image without deleting the product
exports.deleteProductImage = async (req, res, next) => {
  try {
    const productId = parseInt(req.params.productId, 10);
    const imageId = parseInt(req.params.imageId, 10);
    if (Number.isNaN(productId) || Number.isNaN(imageId) || productId <= 0 || imageId <= 0) {
      return res.status(404).json({ success: false, message: 'Product image not found' });
    }

    const existing = await db.query(
      'SELECT id, product_id, image_url FROM product_images WHERE id = $1 AND product_id = $2',
      [imageId, productId]
    );

    if (existing.length === 0) {
      return res.status(404).json({ success: false, message: 'Product image not found' });
    }

    await db.withTransaction(async (conn) => {
      await conn.query('DELETE FROM product_images WHERE id = $1 AND product_id = $2', [imageId, productId]);

      const { rows: remaining } = await conn.query(
        'SELECT id FROM product_images WHERE product_id = $1 ORDER BY image_order ASC, id ASC',
        [productId]
      );
      for (let i = 0; i < remaining.length; i++) {
        await conn.query('UPDATE product_images SET image_order = $1 WHERE id = $2', [i + 1, remaining[i].id]);
      }
    });

    await logAdminAction(req.admin.id, 'PRODUCT_IMAGE_DELETED', 'PRODUCT', productId, {
      image_id: imageId,
      image_url: existing[0].image_url
    });

    return res.status(200).json({
      success: true,
      message: 'Product image deleted successfully'
    });
  } catch (error) {
    next(error);
  }
};

// 9. Admin: Set an image as the main / primary image
exports.setPrimaryProductImage = async (req, res, next) => {
  try {
    const productId = parseInt(req.params.productId, 10);
    const imageId = parseInt(req.params.imageId, 10);
    if (Number.isNaN(productId) || Number.isNaN(imageId) || productId <= 0 || imageId <= 0) {
      return res.status(404).json({ success: false, message: 'Product image not found' });
    }

    const existing = await db.query(
      'SELECT id, product_id, image_url FROM product_images WHERE id = $1 AND product_id = $2',
      [imageId, productId]
    );

    if (existing.length === 0) {
      return res.status(404).json({ success: false, message: 'Product image not found' });
    }

    await db.withTransaction(async (conn) => {
      const { rows: allImgs } = await conn.query(
        'SELECT id FROM product_images WHERE product_id = $1 ORDER BY image_order ASC, id ASC',
        [productId]
      );

      const reorderedIds = [
        imageId,
        ...allImgs.map((img) => img.id).filter((imgId) => imgId !== imageId)
      ];

      for (let i = 0; i < reorderedIds.length; i++) {
        await conn.query('UPDATE product_images SET image_order = $1 WHERE id = $2', [i + 1, reorderedIds[i]]);
      }
    });

    await logAdminAction(req.admin.id, 'PRODUCT_PRIMARY_IMAGE_UPDATED', 'PRODUCT', productId, {
      primary_image_id: imageId,
      image_url: existing[0].image_url
    });

    return res.status(200).json({
      success: true,
      message: 'Primary image updated successfully'
    });
  } catch (error) {
    next(error);
  }
};

// 10. Admin: Reorder multiple product images
exports.reorderProductImages = async (req, res, next) => {
  try {
    const productId = parseInt(req.params.productId, 10);
    if (Number.isNaN(productId) || productId <= 0) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }

    const { imageIds } = req.body;

    if (!Array.isArray(imageIds) || imageIds.length === 0) {
      return res.status(400).json({ success: false, message: 'imageIds array is required' });
    }

    const currentImgs = await db.query(
      'SELECT id FROM product_images WHERE product_id = $1',
      [productId]
    );

    const validIdSet = new Set(currentImgs.map((img) => img.id));
    for (const id of imageIds) {
      if (!validIdSet.has(parseInt(id, 10))) {
        return res.status(400).json({ success: false, message: `Image ID ${id} does not belong to this product` });
      }
    }

    await db.withTransaction(async (conn) => {
      for (let i = 0; i < imageIds.length; i++) {
        await conn.query('UPDATE product_images SET image_order = $1 WHERE id = $2 AND product_id = $3', [
          i + 1,
          parseInt(imageIds[i], 10),
          productId
        ]);
      }
    });

    await logAdminAction(req.admin.id, 'PRODUCT_IMAGES_REORDERED', 'PRODUCT', productId, {
      new_order: imageIds
    });

    return res.status(200).json({
      success: true,
      message: 'Images reordered successfully'
    });
  } catch (error) {
    next(error);
  }
};
