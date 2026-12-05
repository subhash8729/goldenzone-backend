const db = require('../config/db');

exports.getDashboardStats = async (req, res, next) => {
  try {
    const { date_filter = 'all', start_date, end_date } = req.query;

    let dateWhereOrders = `WHERE deleted_at IS NULL`;
    const params = [];

    if (date_filter === 'today') {
      dateWhereOrders += ` AND created_at::date = CURRENT_DATE`;
    } else if (date_filter === '7days') {
      dateWhereOrders += ` AND created_at >= NOW() - INTERVAL '7 days'`;
    } else if (date_filter === '30days') {
      dateWhereOrders += ` AND created_at >= NOW() - INTERVAL '30 days'`;
    } else if (date_filter === 'this_month') {
      dateWhereOrders += ` AND EXTRACT(MONTH FROM created_at) = EXTRACT(MONTH FROM CURRENT_DATE) AND EXTRACT(YEAR FROM created_at) = EXTRACT(YEAR FROM CURRENT_DATE)`;
    } else if (date_filter === 'custom' && start_date && end_date) {
      dateWhereOrders += ` AND created_at BETWEEN $1 AND $2`;
      params.push(start_date, end_date);
    }

    // 1. Product stats
    const prodRows = await db.query(
      `SELECT
        COUNT(*) AS total_products,
        COALESCE(SUM(CASE WHEN is_active = TRUE THEN 1 ELSE 0 END), 0) AS active_products,
        COALESCE(SUM(CASE WHEN is_out_of_stock = TRUE THEN 1 ELSE 0 END), 0) AS out_of_stock_products,
        0 AS deleted_products
       FROM products`
    );
    const prodStats = prodRows[0] || {};

    // 2. Customer count
    const custRows = await db.query(`SELECT COUNT(*) AS total_customers FROM customers`);
    const custStats = custRows[0] || {};

    // 3. Order counts & revenue (strictly paid non-deleted orders)
    const orderRows = await db.query(
      `SELECT
        COUNT(CASE WHEN payment_status = 'PAID' THEN 1 END) AS total_orders,
        COALESCE(SUM(CASE WHEN payment_status = 'PAID' AND is_shipped = FALSE AND is_delivered = FALSE THEN 1 ELSE 0 END), 0) AS pending_orders,
        COALESCE(SUM(CASE WHEN payment_status = 'PAID' AND is_shipped = TRUE AND is_delivered = FALSE THEN 1 ELSE 0 END), 0) AS shipped_orders,
        COALESCE(SUM(CASE WHEN payment_status = 'PAID' AND is_delivered = TRUE THEN 1 ELSE 0 END), 0) AS delivered_orders,
        COALESCE(SUM(CASE WHEN payment_status = 'PAID' THEN total_amount ELSE 0 END), 0) AS total_revenue,
        COALESCE(SUM(CASE WHEN payment_status = 'PAID' AND is_delivered = TRUE THEN total_amount ELSE 0 END), 0) AS delivered_revenue,
        COALESCE(SUM(CASE WHEN payment_status = 'PAID' AND is_delivered = FALSE THEN total_amount ELSE 0 END), 0) AS pending_revenue
       FROM orders
       ${dateWhereOrders}`,
      params
    );
    const orderStats = orderRows[0] || {};

    // 4. Deleted orders count
    const deletedRows = await db.query(
      `SELECT COUNT(*) AS deleted_orders FROM orders WHERE deleted_at IS NOT NULL`
    );
    const deletedOrdersStats = deletedRows[0] || {};

    // 5. Today's and This Month's Revenue
    const todayRevRows = await db.query(
      `SELECT COALESCE(SUM(total_amount), 0) AS today_rev
       FROM orders
       WHERE deleted_at IS NULL AND payment_status = 'PAID' AND created_at::date = CURRENT_DATE`
    );
    const todayRevenue = todayRevRows[0] || {};

    const monthRevRows = await db.query(
      `SELECT COALESCE(SUM(total_amount), 0) AS month_rev
       FROM orders
       WHERE deleted_at IS NULL
         AND payment_status = 'PAID'
         AND EXTRACT(MONTH FROM created_at) = EXTRACT(MONTH FROM CURRENT_DATE)
         AND EXTRACT(YEAR FROM created_at) = EXTRACT(YEAR FROM CURRENT_DATE)`
    );
    const thisMonthRevenue = monthRevRows[0] || {};

    // 6. Recent 5 orders for dashboard glance
    const recentOrders = await db.query(
      `SELECT id, order_number, full_name, primary_mobile, total_amount, is_shipped, is_delivered, created_at
       FROM orders
       WHERE deleted_at IS NULL
       ORDER BY id DESC
       LIMIT 5`
    );

    return res.status(200).json({
      success: true,
      stats: {
        products: {
          total: parseInt(prodStats.total_products || 0, 10),
          active: parseInt(prodStats.active_products || 0, 10),
          outOfStock: parseInt(prodStats.out_of_stock_products || 0, 10),
          deleted: parseInt(prodStats.deleted_products || 0, 10)
        },
        customers: {
          total: parseInt(custStats.total_customers || 0, 10)
        },
        orders: {
          total: parseInt(orderStats.total_orders || 0, 10),
          pending: parseInt(orderStats.pending_orders || 0, 10),
          shipped: parseInt(orderStats.shipped_orders || 0, 10),
          delivered: parseInt(orderStats.delivered_orders || 0, 10),
          deleted: parseInt(deletedOrdersStats.deleted_orders || 0, 10)
        },
        revenue: {
          total: parseFloat(orderStats.total_revenue || 0),
          delivered: parseFloat(orderStats.delivered_revenue || 0),
          pending: parseFloat(orderStats.pending_revenue || 0),
          today: parseFloat(todayRevenue.today_rev || 0),
          thisMonth: parseFloat(thisMonthRevenue.month_rev || 0)
        },
        recentOrders: (recentOrders || []).map((ro) => ({
          ...ro,
          total_amount: parseFloat(ro.total_amount)
        }))
      }
    });
  } catch (error) {
    next(error);
  }
};
