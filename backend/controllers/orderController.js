import Order from "../models/orderModel.js";
import razorpayInstance from "../config/razorpay.config.js";
import crypto from "crypto";
import {
  OrderError,
  assertInStock,
  quoteOrder,
  releaseStock,
  reserveStock,
} from "../services/orderService.js";

const DUPLICATE_KEY = 11000;
const PAYMENT_METHODS = ["razorpay", "cash_on_delivery"];

const sendError = (res, error, fallback = "Could not process the order") => {
  if (error instanceof OrderError) {
    return res.status(error.status).json({ message: error.message });
  }
  if (error.name === "ValidationError") {
    return res.status(400).json({ message: error.message });
  }
  console.error(fallback, error);
  return res.status(500).json({ message: fallback });
};

const isValidSignature = (orderId, paymentId, signature) => {
  if (typeof signature !== "string") return false;
  const expected = crypto
    .createHmac("sha256", process.env.RAZORPAY_KEY_SECRET)
    .update(`${orderId}|${paymentId}`)
    .digest("hex");
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

/** Identifies a set of items regardless of the order they are listed in. */
const fingerprint = (items) => {
  const lines = items.map(
    (item) => `${item.product}:${item.selectedSize}:${item.quantity}`,
  );
  return crypto
    .createHash("sha256")
    .update(lines.sort().join("|"))
    .digest("hex");
};

export const createOrder = async (req, res) => {
  try {
    const { orderItems, shippingAddress, paymentMethod } = req.body;

    if (!PAYMENT_METHODS.includes(paymentMethod)) {
      throw new OrderError(400, "This payment method is not available");
    }

    const quote = await quoteOrder(orderItems);
    const order = new Order({
      user: req.user._id,
      ...quote,
      shippingAddress,
      paymentMethod,
      // Razorpay orders are saved as paid by verifyPayment.
      isPaid: false,
    });
    // Before taking any money, so a paid order cannot fail on a bad address.
    await order.validate();

    if (paymentMethod === "razorpay") {
      await assertInStock(quote.orderItems);

      const razorpayOrder = await razorpayInstance.orders.create({
        amount: Math.round(quote.totalPrice * 100),
        currency: "INR",
        receipt: `order_${Date.now()}`,
        // verifyPayment reads these back to check what was actually paid for.
        notes: {
          userId: String(req.user._id),
          items: fingerprint(quote.orderItems),
          itemsPrice: String(quote.itemsPrice),
          shippingPrice: String(quote.shippingPrice),
          taxPrice: String(quote.taxPrice),
        },
      });

      return res.status(200).json({
        razorpayOrderId: razorpayOrder.id,
        amount: razorpayOrder.amount,
        currency: razorpayOrder.currency,
      });
    }

    await reserveStock(quote.orderItems);
    try {
      await order.save();
    } catch (error) {
      await releaseStock(quote.orderItems);
      throw error;
    }

    return res.status(201).json(order);
  } catch (error) {
    return sendError(res, error);
  }
};

export const verifyPayment = async (req, res) => {
  try {
    const {
      orderItems,
      shippingAddress,
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature,
    } = req.body;

    if (
      !isValidSignature(
        razorpay_order_id,
        razorpay_payment_id,
        razorpay_signature,
      )
    ) {
      return res.status(400).json({ message: "Invalid Razorpay signature" });
    }

    const quote = await quoteOrder(orderItems);
    const { notes, amount } =
      await razorpayInstance.orders.fetch(razorpay_order_id);

    if (
      notes?.userId !== String(req.user._id) ||
      notes?.items !== fingerprint(quote.orderItems)
    ) {
      return res
        .status(400)
        .json({ message: "Payment does not match this order" });
    }

    const order = new Order({
      user: req.user._id,
      orderItems: quote.orderItems,
      shippingAddress,
      paymentMethod: "razorpay",
      // What the customer paid, even if a price changed in the meantime.
      itemsPrice: Number(notes.itemsPrice),
      shippingPrice: Number(notes.shippingPrice),
      taxPrice: Number(notes.taxPrice),
      totalPrice: amount / 100,
      isPaid: true,
      paidAt: Date.now(),
      paymentResult: {
        orderId: razorpay_order_id,
        paymentId: razorpay_payment_id,
        status: "paid",
      },
    });
    await order.save();

    // The money has been taken, so keep the order even if stock just ran out.
    try {
      await reserveStock(quote.orderItems);
    } catch (error) {
      console.error(`Paid order ${order._id} is short of stock:`, error.message);
    }

    return res.status(201).json(order);
  } catch (error) {
    if (error.code === DUPLICATE_KEY) {
      return res
        .status(409)
        .json({ message: "This payment already has an order" });
    }
    console.error(
      `No order was created for payment ${req.body?.razorpay_payment_id}:`,
      error.message,
    );
    return sendError(res, error, "Payment verification failed");
  }
};

export const getOrderById = async (req, res) => {
  try {
    const order = await Order.findOne({
      _id: req.params.id,
      user: req.user._id,
    })
      .populate("user", "name email")
      .populate("orderItems.product");

    if (order) {
      res.json(order);
    } else {
      res.status(404).json({ message: "Order not found" });
    }
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

export const getMyOrders = async (req, res) => {
  try {
    const orders = await Order.find({ user: req.user._id }).populate(
      "orderItems.product",
    );
    res.json(orders);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};
