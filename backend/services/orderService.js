import mongoose from "mongoose";
import Product from "../models/Product.js";

// Keep in step with calculatePrice in frontend/src/pages/CheckoutPage.jsx.
const FREE_SHIPPING_OVER = 500;
const SHIPPING_FEE = 40;
const TAX_RATE = 0.15;

/** An error whose message is safe and useful to show to the customer. */
export class OrderError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const roundMoney = (amount) => Number(amount.toFixed(2));

/**
 * Prices an order from the database. The browser only says which products,
 * sizes and quantities it wants; any prices it sends are ignored.
 */
export const quoteOrder = async (requestedItems) => {
  if (!Array.isArray(requestedItems) || requestedItems.length === 0) {
    throw new OrderError(400, "No order items");
  }

  const ids = requestedItems.map((item) => String(item?.product));
  if (!ids.every((id) => mongoose.isValidObjectId(id))) {
    throw new OrderError(400, "Invalid product in order");
  }

  const products = await Product.find({ _id: { $in: ids } });
  const productsById = new Map(products.map((p) => [String(p._id), p]));

  const orderItems = requestedItems.map(({ selectedSize, quantity }, index) => {
    const product = productsById.get(ids[index]);
    if (!product || !product.isActive) {
      throw new OrderError(404, "A product in your cart is no longer available");
    }
    if (!Number.isInteger(quantity) || quantity < 1) {
      throw new OrderError(400, `Invalid quantity for ${product.productName}`);
    }
    if (!product.productSize.includes(selectedSize)) {
      throw new OrderError(
        400,
        `${product.productName} is not available in that size`,
      );
    }
    return {
      product: product._id,
      selectedSize,
      quantity,
      price: product.productPrice,
    };
  });

  const itemsPrice = roundMoney(
    orderItems.reduce((sum, item) => sum + item.price * item.quantity, 0),
  );
  const shippingPrice = itemsPrice > FREE_SHIPPING_OVER ? 0 : SHIPPING_FEE;
  const taxPrice = roundMoney(itemsPrice * TAX_RATE);
  const totalPrice = roundMoney(itemsPrice + shippingPrice + taxPrice);

  return { orderItems, itemsPrice, shippingPrice, taxPrice, totalPrice };
};

const outOfStock = () =>
  new OrderError(400, "Not enough stock for an item in your cart");

/** Stock is kept per product, so add up the sizes of the same product. */
const quantityByProduct = (items) => {
  const totals = new Map();
  for (const { product, quantity } of items) {
    const id = String(product);
    totals.set(id, (totals.get(id) ?? 0) + quantity);
  }
  return [...totals];
};

export const assertInStock = async (items) => {
  for (const [id, quantity] of quantityByProduct(items)) {
    const available = await Product.exists({
      _id: id,
      stockQuantity: { $gte: quantity },
    });
    if (!available) throw outOfStock();
  }
};

const addStock = (id, quantity) =>
  Product.updateOne({ _id: id }, { $inc: { stockQuantity: quantity } });

/**
 * Takes the stock for every item or for none. Each update checks and subtracts
 * in one step, so two customers cannot both buy the last piece.
 */
export const reserveStock = async (items) => {
  const reserved = [];
  for (const [id, quantity] of quantityByProduct(items)) {
    const { modifiedCount } = await Product.updateOne(
      { _id: id, stockQuantity: { $gte: quantity } },
      { $inc: { stockQuantity: -quantity } },
    );
    if (modifiedCount === 0) {
      for (const [doneId, doneQuantity] of reserved) {
        await addStock(doneId, doneQuantity);
      }
      throw outOfStock();
    }
    reserved.push([id, quantity]);
  }
};

export const releaseStock = async (items) => {
  for (const [id, quantity] of quantityByProduct(items)) {
    await addStock(id, quantity);
  }
};
