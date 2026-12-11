const db = require('../config/db');
const razorpayService = require('../services/razorpayService');

function formatReadableDate(date) {
  if (!date) return '';
  const d = new Date(date);
  return d.toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true
  });
}

/**
 * 1. Customer: Verify payment signature after checkout modal
 * Verifies Razorpay HMAC SHA256 signature and confirms order idempotently.
 */
exports.verifyPayment = async (req, res, next) => {
  try {
    const customerId = req.user.id;
    const {
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature
    } = req.body;

    if (
      !razorpay_order_id ||
      !razorpay_payment_id ||
      !razorpay_signature ||
      typeof razorpay_order_id !== 'string' ||
      typeof razorpay_payment_id !== 'string' ||
      typeof razorpay_signature !== 'string'
    ) {
      return res.status(400).json({
        success: false,
        message: 'Missing or invalid required Razorpay payment verification fields.'
      });
    }

    const cleanOrderId = razorpay_order_id.trim();
    const cleanPaymentId = razorpay_payment_id.trim();
    const cleanSignature = razorpay_signature.trim();

    const isValid = razorpayService.verifyPaymentSignature({
      razorpay_order_id: cleanOrderId,
      razorpay_payment_id: cleanPaymentId,
      razorpay_signature: cleanSignature
    });

    if (!isValid) {
      await db.query(
        `UPDATE order_drafts
         SET status = 'FAILED'
         WHERE razorpay_order_id = $1 AND user_id = $2 AND status = 'INITIATED'`,
        [cleanOrderId, customerId]
      );

      return res.status(400).json({
        success: false,
        message: 'Payment signature verification failed. Transaction was not authenticated.'
      });
    }

    let paymentMethod = 'RAZORPAY';
    let rzpPayment = null;
    try {
      rzpPayment = await razorpayService.fetchPaymentDetails(cleanPaymentId);
      if (rzpPayment) {
        if (rzpPayment.method) {
          paymentMethod = String(rzpPayment.method).toUpperCase();
        }

        if (rzpPayment.status) {
          const statusLower = String(rzpPayment.status).toLowerCase();
          if (!['captured', 'authorized'].includes(statusLower)) {
            await db.query(
              `UPDATE order_drafts
               SET status = 'FAILED'
               WHERE razorpay_order_id = $1 AND user_id = $2 AND status = 'INITIATED'`,
              [cleanOrderId, customerId]
            );

            return res.status(400).json({
              success: false,
              message: `Payment verification failed: Razorpay payment status is "${rzpPayment.status}".`
            });
          }
        }

        if (rzpPayment.order_id && rzpPayment.order_id !== cleanOrderId) {
          return res.status(400).json({
            success: false,
            message: 'Payment verification failed: Razorpay payment is not associated with this order.'
          });
        }

        if (rzpPayment.currency && String(rzpPayment.currency).toUpperCase() !== 'INR') {
          return res.status(400).json({
            success: false,
            message: 'Payment verification failed: Unsupported currency.'
          });
        }
      }
    } catch (e) {
      console.log('Notice: Live payment fetch skipped or errored:', e.message);
    }

    // Create confirmed order atomically in PostgreSQL transaction
    const verifyResult = await db.withTransaction(async (conn) => {
      const { rows: draftRows } = await conn.query(
        `SELECT * FROM order_drafts WHERE razorpay_order_id = $1 FOR UPDATE`,
        [cleanOrderId]
      );

      if (draftRows.length === 0) {
        const error = new Error('Checkout session corresponding to this payment was not found or has expired.');
        error.statusCode = 404;
        throw error;
      }

      const draft = draftRows[0];
      if (draft.user_id !== customerId) {
        const error = new Error('This checkout session does not belong to your account.');
        error.statusCode = 403;
        throw error;
      }

      const draftAgeMs = Date.now() - new Date(draft.created_at).getTime();
      if (draftAgeMs > 24 * 60 * 60 * 1000) {
        const error = new Error('Checkout session has expired. Please initiate a new order.');
        error.statusCode = 400;
        throw error;
      }

      if (rzpPayment && rzpPayment.amount) {
        const expectedPaise = Math.round(Number(draft.payable_amount) * 100);
        if (Number(rzpPayment.amount) !== expectedPaise) {
          const error = new Error(`Payment amount mismatch. Expected: ₹${draft.payable_amount}, received: ₹${Number(rzpPayment.amount) / 100}.`);
          error.statusCode = 400;
          throw error;
        }
      }

      const { rows: existingOrders } = await conn.query(
        `SELECT id, order_number, payment_status, user_id
         FROM orders WHERE razorpay_order_id = $1 FOR UPDATE`,
        [cleanOrderId]
      );

      if (existingOrders.length > 0) {
        const existing = existingOrders[0];
        if (existing.user_id !== customerId) {
          const error = new Error('This payment does not belong to your account.');
          error.statusCode = 403;
          throw error;
        }
        return {
          alreadyVerified: true,
          orderNumber: existing.order_number,
          orderId: existing.id
        };
      }

      if (draft.status === 'COMPLETED') {
        const { rows: ordersByNumber } = await conn.query(
          `SELECT id, order_number, user_id FROM orders WHERE order_number = $1 FOR UPDATE`,
          [draft.order_number]
        );
        if (ordersByNumber.length > 0) {
          const existing = ordersByNumber[0];
          if (existing.user_id !== customerId) {
            const error = new Error('This payment does not belong to your account.');
            error.statusCode = 403;
            throw error;
          }
          return {
            alreadyVerified: true,
            orderNumber: existing.order_number,
            orderId: existing.id
          };
        }
      }

      const delivery = typeof draft.delivery_details === 'string' ? JSON.parse(draft.delivery_details) : draft.delivery_details;
      const items = typeof draft.items_data === 'string' ? JSON.parse(draft.items_data) : draft.items_data;

      const { rows: orderInsert } = await conn.query(
        `INSERT INTO orders (
          order_number, user_id, full_name, primary_mobile, secondary_mobile,
          address, state, district, city, village, pincode,
          latitude, longitude, maps_url,
          subtotal, shipping_amount, total_amount, payment_mode, advance_amount, remaining_cod_amount,
          payment_status, razorpay_order_id, is_shipped, is_delivered
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, 'PAID', $21, FALSE, FALSE)
        RETURNING id`,
        [
          draft.order_number,
          draft.user_id,
          delivery.full_name,
          delivery.primary_mobile,
          delivery.secondary_mobile || null,
          delivery.address,
          delivery.state,
          delivery.district,
          delivery.city || null,
          delivery.village || null,
          delivery.pincode,
          delivery.validLat || null,
          delivery.validLng || null,
          delivery.mapsUrl || null,
          draft.subtotal,
          draft.shipping_amount,
          draft.total_amount,
          draft.payment_mode,
          draft.advance_amount,
          draft.remaining_cod_amount,
          cleanOrderId
        ]
      );

      const newOrderId = orderInsert[0].id;

      for (const it of items) {
        await conn.query(
          `INSERT INTO order_items (
            order_id, product_id, product_name, product_sku, product_image,
            unit_price, quantity, subtotal_price
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            newOrderId,
            it.productId || it.product_id,
            it.name || it.product_name,
            it.sku || it.product_sku,
            it.image || it.product_image || '',
            it.unitPrice || it.unit_price,
            it.quantity,
            it.subtotalPrice || it.subtotal_price
          ]
        );
      }

      await conn.query(
        `INSERT INTO payments (
          order_id, user_id, amount, payment_mode, payment_type, remaining_cod_amount,
          payment_method, transaction_id, razorpay_order_id, razorpay_payment_id,
          razorpay_signature, payment_status, gateway
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'PAID', 'RAZORPAY')`,
        [
          newOrderId,
          draft.user_id,
          draft.payable_amount,
          draft.payment_mode,
          draft.payment_mode === 'COD' ? 'COD_ADVANCE' : 'FULL',
          draft.remaining_cod_amount,
          paymentMethod,
          cleanPaymentId,
          cleanOrderId,
          cleanPaymentId,
          cleanSignature
        ]
      );

      await conn.query(
        `UPDATE order_drafts SET status = 'COMPLETED' WHERE id = $1`,
        [draft.id]
      );

      await conn.query(
        `UPDATE customers
         SET full_name = CASE WHEN $1 NOT IN ('Customer', 'Not Named') AND $1 <> '' THEN $1 ELSE full_name END,
             secondary_mobile = COALESCE($2, secondary_mobile),
             address = $3,
             state = CASE WHEN $4 NOT IN ('India', 'N/A') AND $4 <> '' THEN $4 ELSE COALESCE(state, $4) END,
             district = CASE WHEN $5 NOT LIKE 'PIN %' AND $5 <> 'N/A' AND $5 <> '' THEN $5 ELSE COALESCE(district, $5) END,
             city = COALESCE($6, city),
             village = COALESCE($7, village),
             pincode = $8
         WHERE id = $9`,
        [
          delivery.full_name || 'Customer',
          delivery.secondary_mobile || null,
          delivery.address,
          delivery.state || 'India',
          delivery.district || `PIN ${delivery.pincode}`,
          delivery.city || null,
          delivery.village || null,
          delivery.pincode,
          draft.user_id
        ]
      );

      return {
        alreadyVerified: false,
        orderNumber: draft.order_number,
        orderId: newOrderId
      };
    });

    return res.status(200).json({
      success: true,
      message: 'Payment verified successfully and order placed!',
      orderNumber: verifyResult.orderNumber,
      orderId: verifyResult.orderId,
      paymentId: cleanPaymentId
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    next(error);
  }
};

/**
 * 2. Record payment failure or cancellation from client
 */
exports.handlePaymentFailed = async (req, res, next) => {
  try {
    const customerId = req.user.id;
    const {
      razorpay_order_id,
      error_description,
      error_code
    } = req.body;

    const reason = error_description || error_code || 'Payment cancelled or dismissed by customer';
    const isCancel = String(reason).toLowerCase().includes('cancel') || String(reason).toLowerCase().includes('dismiss');
    const newStatus = isCancel ? 'CANCELLED' : 'FAILED';

    if (razorpay_order_id && typeof razorpay_order_id === 'string') {
      const cleanOrderId = razorpay_order_id.trim();
      await db.query(
        `UPDATE order_drafts
         SET status = $1
         WHERE razorpay_order_id = $2 AND user_id = $3 AND status = 'INITIATED'`,
        [newStatus, cleanOrderId, customerId]
      );
    }

    return res.status(200).json({
      success: true,
      message: 'Payment failure recorded'
    });
  } catch (error) {
    next(error);
  }
};

/**
 * 3. Razorpay Official Webhook Handler
 */
exports.handleWebhook = async (req, res, next) => {
  try {
    const signature = req.headers['x-razorpay-signature'] || (typeof req.get === 'function' ? req.get('x-razorpay-signature') : null);
    const rawBody = req.rawBody;

    if (!signature || !rawBody) {
      console.warn('⚠️ [Razorpay Webhook]: Missing signature or raw body.');
      return res.status(400).json({ success: false, message: 'Missing signature or payload.' });
    }

    const isValid = razorpayService.verifyWebhookSignature(rawBody, signature);

    if (!isValid) {
      console.warn('⚠️ [Razorpay Webhook]: Signature mismatch or unauthenticated webhook request.');
      return res.status(400).json({ success: false, message: 'Invalid webhook signature.' });
    }

    const event = req.body.event;
    const payload = req.body.payload;
    const eventId = req.headers['x-razorpay-event-id'] || req.body.event_id || req.body.id;

    console.log(`🔔 [Razorpay Webhook Event]: ${event} (Event ID: ${eventId || 'N/A'})`);

    const allowedEvents = [
      'payment.captured',
      'payment.failed',
      'refund.created',
      'refund.processed',
      'refund.failed'
    ];

    if (!allowedEvents.includes(event)) {
      console.log(`ℹ️ [Razorpay Webhook]: Ignoring unrelated event "${event}"`);
      return res.status(200).json({ status: 'ignored_unrelated_event' });
    }

    if (eventId) {
      const existingEvents = await db.query(
        'SELECT event_id FROM webhook_events WHERE event_id = $1 LIMIT 1',
        [eventId]
      );

      if (existingEvents.length > 0) {
        console.log(`ℹ️ [Razorpay Webhook]: Event ${eventId} was already processed idempotently.`);
        return res.status(200).json({ status: 'ok', already_processed: true });
      }
    }

    await db.withTransaction(async (conn) => {
      if (eventId) {
        const evtInsert = await conn.query(
          'INSERT INTO webhook_events (event_id, event_type, payload) VALUES ($1, $2, $3::jsonb) ON CONFLICT (event_id) DO NOTHING RETURNING event_id',
          [eventId, event, JSON.stringify({ event, eventId, timestamp: Date.now() })]
        );
        if (evtInsert.rowCount === 0) {
          console.log(`ℹ️ [Razorpay Webhook]: Concurrent event ${eventId} already recorded.`);
          return;
        }
      }

      if (event === 'payment.captured') {
        const paymentEntity = payload.payment?.entity;
        const rzpOrderId = paymentEntity?.order_id;
        const rzpPaymentId = paymentEntity?.id;
        const entityAmount = paymentEntity?.amount;
        const entityCurrency = paymentEntity?.currency;
        const method = paymentEntity?.method ? String(paymentEntity.method).toUpperCase() : 'RAZORPAY';

        if (rzpOrderId) {
          const { rows: draftRows } = await conn.query(
            `SELECT * FROM order_drafts WHERE razorpay_order_id = $1 FOR UPDATE`,
            [rzpOrderId]
          );

          const { rows: orders } = await conn.query(
            `SELECT id, order_number, payment_status
             FROM orders WHERE razorpay_order_id = $1 FOR UPDATE`,
            [rzpOrderId]
          );

          if (orders.length > 0) {
            const order = orders[0];
            if (order.payment_status !== 'PAID') {
              await conn.query(
                `UPDATE orders SET payment_status = 'PAID' WHERE id = $1`,
                [order.id]
              );
              await conn.query(
                `UPDATE payments
                 SET payment_status = 'PAID',
                     razorpay_payment_id = COALESCE($1, razorpay_payment_id),
                     transaction_id = COALESCE($2, transaction_id),
                     payment_method = $3,
                     error_reason = NULL
                 WHERE order_id = $4 OR razorpay_order_id = $5`,
                [rzpPaymentId, rzpPaymentId, method, order.id, rzpOrderId]
              );
              console.log(`✅ [Razorpay Webhook]: Existing Order #${order.order_number} confirmed & marked as PAID via payment.captured`);
            }
          } else if (draftRows.length > 0) {
            const draft = draftRows[0];

            if (draft.status === 'COMPLETED') {
              console.log(`ℹ️ [Razorpay Webhook]: Draft ${rzpOrderId} is already COMPLETED. Skipping duplicate creation.`);
              return;
            }

            const expectedPaise = Math.round(Number(draft.payable_amount) * 100);
            if (entityAmount && Number(entityAmount) !== expectedPaise) {
              console.error(`❌ [Razorpay Webhook]: Amount mismatch for order ${rzpOrderId}! Expected: ${expectedPaise} paise, Received: ${entityAmount} paise. Rejecting.`);
              return;
            }

            if (entityCurrency && String(entityCurrency).toUpperCase() !== 'INR') {
              console.error(`❌ [Razorpay Webhook]: Currency mismatch for order ${rzpOrderId}! Expected INR, Received: ${entityCurrency}. Rejecting.`);
              return;
            }

            const delivery = typeof draft.delivery_details === 'string' ? JSON.parse(draft.delivery_details) : draft.delivery_details;
            const items = typeof draft.items_data === 'string' ? JSON.parse(draft.items_data) : draft.items_data;

            const { rows: orderInsert } = await conn.query(
              `INSERT INTO orders (
                order_number, user_id, full_name, primary_mobile, secondary_mobile,
                address, state, district, city, village, pincode,
                latitude, longitude, maps_url,
                subtotal, shipping_amount, total_amount, payment_mode, advance_amount, remaining_cod_amount,
                payment_status, razorpay_order_id, is_shipped, is_delivered
              ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, 'PAID', $21, FALSE, FALSE)
              RETURNING id`,
              [
                draft.order_number,
                draft.user_id,
                delivery.full_name,
                delivery.primary_mobile,
                delivery.secondary_mobile || null,
                delivery.address,
                delivery.state,
                delivery.district,
                delivery.city || null,
                delivery.village || null,
                delivery.pincode,
                delivery.validLat || null,
                delivery.validLng || null,
                delivery.mapsUrl || null,
                draft.subtotal,
                draft.shipping_amount,
                draft.total_amount,
                draft.payment_mode,
                draft.advance_amount,
                draft.remaining_cod_amount,
                rzpOrderId
              ]
            );

            const newOrderId = orderInsert[0].id;

            for (const it of items) {
              await conn.query(
                `INSERT INTO order_items (
                  order_id, product_id, product_name, product_sku, product_image,
                  unit_price, quantity, subtotal_price
                ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
                [
                  newOrderId,
                  it.productId || it.product_id,
                  it.name || it.product_name,
                  it.sku || it.product_sku,
                  it.image || it.product_image || '',
                  it.unitPrice || it.unit_price,
                  it.quantity,
                  it.subtotalPrice || it.subtotal_price
                ]
              );
            }

            await conn.query(
              `INSERT INTO payments (
                order_id, user_id, amount, payment_mode, payment_type, remaining_cod_amount,
                payment_method, transaction_id, razorpay_order_id, razorpay_payment_id,
                payment_status, gateway
              ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'PAID', 'RAZORPAY')`,
              [
                newOrderId,
                draft.user_id,
                draft.payable_amount,
                draft.payment_mode,
                draft.payment_mode === 'COD' ? 'COD_ADVANCE' : 'FULL',
                draft.remaining_cod_amount,
                method,
                rzpPaymentId,
                rzpOrderId,
                rzpPaymentId
              ]
            );

            await conn.query(
              `UPDATE order_drafts SET status = 'COMPLETED' WHERE id = $1`,
              [draft.id]
            );

            console.log(`✅ [Razorpay Webhook]: Order #${draft.order_number} created from draft and marked PAID via webhook payment.captured`);
          }
        }
      } else if (event === 'payment.failed') {
        const paymentEntity = payload.payment?.entity;
        const rzpOrderId = paymentEntity?.order_id;
        const failReason = paymentEntity?.error_description || paymentEntity?.error_code || 'Payment failed';

        if (rzpOrderId) {
          await conn.query(
            `UPDATE order_drafts
             SET status = 'FAILED'
             WHERE razorpay_order_id = $1 AND status = 'INITIATED'`,
            [rzpOrderId]
          );

          await conn.query(
            `UPDATE payments
             SET payment_status = 'FAILED',
                 error_reason = $1
             WHERE razorpay_order_id = $2 AND payment_status <> 'PAID'`,
            [failReason, rzpOrderId]
          );

          console.log(`ℹ️ [Razorpay Webhook]: Draft for ${rzpOrderId} marked as FAILED (${failReason})`);
        }
      } else if (event === 'refund.created' || event === 'refund.processed') {
        const refundEntity = payload.refund?.entity;
        const paymentEntity = payload.payment?.entity;
        const rzpPaymentId = refundEntity?.payment_id || paymentEntity?.id;
        const refundId = refundEntity?.id;
        const refundAmount = refundEntity?.amount ? refundEntity.amount / 100 : 0.0;
        const refundStatus = refundEntity?.status || (event === 'refund.processed' ? 'processed' : 'created');

        if (rzpPaymentId) {
          await conn.query(
            `UPDATE payments
             SET refund_id = $1,
                 refund_amount = $2,
                 refund_status = $3,
                 refunded_at = NOW(),
                 payment_status = CASE WHEN $4 = 'processed' THEN 'REFUNDED' ELSE payment_status END
             WHERE razorpay_payment_id = $5`,
            [refundId, refundAmount, refundStatus, refundStatus, rzpPaymentId]
          );

          if (refundStatus === 'processed') {
            await conn.query(
              `UPDATE orders o
               SET payment_status = 'REFUNDED'
               FROM payments p
               WHERE p.order_id = o.id AND p.razorpay_payment_id = $1`,
              [rzpPaymentId]
            );
          }

          console.log(`↩️ [Razorpay Webhook]: Refund ${refundId} recorded for payment ${rzpPaymentId} (${refundStatus})`);
        }
      } else if (event === 'refund.failed') {
        const refundEntity = payload.refund?.entity;
        const rzpPaymentId = refundEntity?.payment_id;
        const refundId = refundEntity?.id;
        const errReason = refundEntity?.error_description || 'Refund processing failed';

        if (rzpPaymentId) {
          await conn.query(
            `UPDATE payments
             SET refund_id = $1,
                 refund_status = 'failed',
                 error_reason = $2
             WHERE razorpay_payment_id = $3`,
            [refundId, errReason, rzpPaymentId]
          );
        }
      }
    });

    return res.status(200).json({ status: 'ok' });
  } catch (error) {
    console.error('❌ [Razorpay Webhook Error]:', error);
    return res.status(200).json({ status: 'error_logged' });
  }
};

/**
 * 4. Admin: Get all real payment records
 */
exports.getPayments = async (req, res, next) => {
  try {
    const { search, payment_status, page = 1, limit = 50 } = req.query;
    const pageNumber = Math.max(1, parseInt(page, 10) || 1);
    const pageSize = Math.min(100, Math.max(1, parseInt(limit, 10) || 50));
    const offset = (pageNumber - 1) * pageSize;
    const params = [];
    const countParams = [];

    let whereSql = '';
    const conditions = [];

    if (payment_status && payment_status !== 'all') {
      const statusIdx = params.length + 1;
      conditions.push(`p.payment_status = $${statusIdx}`);
      params.push(payment_status);
      countParams.push(payment_status);
    }

    if (search && search.trim()) {
      const term = `%${search.trim()}%`;
      const termIdx = params.length + 1;
      conditions.push(
        `(o.order_number ILIKE $${termIdx} OR o.full_name ILIKE $${termIdx} OR o.primary_mobile ILIKE $${termIdx} OR p.transaction_id ILIKE $${termIdx} OR p.razorpay_order_id ILIKE $${termIdx} OR p.razorpay_payment_id ILIKE $${termIdx})`
      );
      params.push(term);
      countParams.push(term);
    }

    if (conditions.length > 0) {
      whereSql = `WHERE ${conditions.join(' AND ')}`;
    }

    const countRows = await db.query(
      `SELECT COUNT(*) AS total FROM payments p LEFT JOIN orders o ON p.order_id = o.id ${whereSql}`,
      countParams
    );
    const totalItems = countRows[0].total;

    const limitIdx = params.length + 1;
    const offsetIdx = params.length + 2;

    const payments = await db.query(
      `SELECT p.*,
              o.order_number,
              o.full_name,
              o.primary_mobile,
              o.is_delivered,
              o.is_shipped,
              o.payment_mode AS order_payment_mode,
              o.advance_amount AS order_advance_amount,
              o.remaining_cod_amount AS order_remaining_cod_amount,
              o.created_at AS order_created_at
       FROM payments p
       LEFT JOIN orders o ON p.order_id = o.id
       ${whereSql}
       ORDER BY p.id DESC
       LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
      [...params, pageSize, offset]
    );

    const formatted = payments.map((pm) => {
      const mode = pm.payment_mode || pm.order_payment_mode || 'ONLINE';
      const type = pm.payment_type || (mode === 'COD' ? 'COD_ADVANCE' : 'FULL');
      const remCod = parseFloat(pm.remaining_cod_amount ?? pm.order_remaining_cod_amount ?? 0);
      const advAmt = parseFloat(pm.order_advance_amount || 0);

      return {
        ...pm,
        amount: parseFloat(pm.amount),
        payment_mode: mode,
        payment_type: type,
        remaining_cod_amount: remCod,
        advance_amount: advAmt,
        refund_amount: parseFloat(pm.refund_amount || 0),
        formatted_date: formatReadableDate(pm.created_at),
        order_date: formatReadableDate(pm.order_created_at),
        formatted_refund_date: pm.refunded_at ? formatReadableDate(pm.refunded_at) : null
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
