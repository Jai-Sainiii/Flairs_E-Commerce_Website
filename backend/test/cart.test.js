import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import mongoose from "mongoose";
import {
  addItemToCart,
  removeCartItem,
  updateCartItem,
} from "../controllers/cartController.js";
import Cart from "../models/Cart.js";
import Product from "../models/Product.js";

const userId = new mongoose.Types.ObjectId();
const product = {
  _id: new mongoose.Types.ObjectId(),
  productPrice: 100,
  productSize: ["M", "L"],
};
const productId = product._id.toString();
let cart;

beforeEach(() => {
  cart = new Cart({
    user: userId,
    items: [
      { product: product._id, selectedSize: "M", quantity: 1 },
      { product: product._id, selectedSize: "L", quantity: 1 },
    ],
  });
  mock.method(Cart, "findOne", () =>
    Object.assign(Promise.resolve(cart), { populate: async () => cart }),
  );
  mock.method(Cart.prototype, "save", async function () {
    return this;
  });
  mock.method(Product, "findById", async () => product);
});

afterEach(() => mock.restoreAll());

const call = async (handler, { body = {}, query = {} } = {}) => {
  const res = { statusCode: 200, body: undefined };
  res.status = (code) => ((res.statusCode = code), res);
  res.json = (value) => ((res.body = value), res);
  const user = { _id: userId };
  await handler({ body, query, params: { productId }, user }, res);
  return res;
};

const quantities = () =>
  Object.fromEntries(cart.items.map((i) => [i.selectedSize, i.quantity]));

test("increase changes only the chosen size", async () => {
  await call(updateCartItem, { body: { action: "increase", size: "L" } });
  assert.deepEqual(quantities(), { M: 1, L: 2 });
});

test("decreasing the last piece removes only that size", async () => {
  await call(updateCartItem, { body: { action: "decrease", size: "L" } });
  assert.deepEqual(quantities(), { M: 1 });
});

test("remove deletes only the chosen size", async () => {
  await call(removeCartItem, { query: { size: "M" } });
  assert.deepEqual(quantities(), { L: 1 });
});

test("a size that is not in the cart is not found", async () => {
  const res = await call(updateCartItem, {
    body: { action: "increase", size: "XL" },
  });
  assert.equal(res.statusCode, 404);
});

test("requests without a size keep working", async () => {
  await call(updateCartItem, { body: { action: "increase" } });
  assert.deepEqual(quantities(), { M: 2, L: 1 });
});

test("adding an existing size increases it", async () => {
  await call(addItemToCart, {
    body: { productId, productSize: "L", quantity: 1 },
  });
  assert.deepEqual(quantities(), { M: 1, L: 2 });
});

test("adding an invalid size or quantity is rejected", async () => {
  for (const body of [
    { productId, productSize: "XS", quantity: 1 },
    { productId, productSize: "L", quantity: -1 },
    { productId, productSize: "L", quantity: "1" },
  ]) {
    assert.equal((await call(addItemToCart, { body })).statusCode, 400);
  }
  assert.deepEqual(quantities(), { M: 1, L: 1 });
});
