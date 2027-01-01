import assert from "node:assert/strict";
import crypto from "node:crypto";
import { afterEach, beforeEach, mock, test } from "node:test";

process.env.RAZORPAY_KEY_ID = "test-key";
process.env.RAZORPAY_KEY_SECRET = "test-secret";

const { default: mongoose } = await import("mongoose");
const { default: razorpay } = await import("../config/razorpay.config.js");
const { default: Order } = await import("../models/orderModel.js");
const { default: Product } = await import("../models/Product.js");
const { createOrder, getOrderById, verifyPayment } = await import(
  "../controllers/orderController.js"
);

const customer = { _id: new mongoose.Types.ObjectId() };
const stranger = { _id: new mongoose.Types.ObjectId() };
const shippingAddress = {
  fullName: "Asha",
  address: "1 Main Road",
  city: "Pune",
  postalCode: "411001",
  country: "India",
  phone: "9999999999",
};

let shirt;
let jacket;
let saved;
let razorpayOrders;

const makeProduct = (productName, productPrice, stockQuantity) =>
  new Product({
    productName,
    productPrice,
    stockQuantity,
    productCategory: "men",
    productType: "topwear",
    productSize: ["M", "L"],
    productDescription: "A product",
    productImages: ["image.png"],
  });

// In-memory stand-ins for the two collections and for Razorpay.
beforeEach(() => {
  shirt = makeProduct("Shirt", 200, 5);
  jacket = makeProduct("Jacket", 1000, 1);
  saved = [];
  razorpayOrders = new Map();

  const byId = (id) =>
    [shirt, jacket].find((product) => String(product._id) === String(id));
  const matching = (filter) => {
    const product = byId(filter._id);
    const needed = filter.stockQuantity?.$gte ?? -Infinity;
    return product && product.stockQuantity >= needed ? product : null;
  };

  mock.method(Product, "find", async ({ _id }) =>
    [...new Set(_id.$in)].map(byId).filter(Boolean),
  );
  mock.method(Product, "exists", async (filter) => matching(filter));
  mock.method(Product, "updateOne", async (filter, { $inc }) => {
    const product = matching(filter);
    if (product) product.stockQuantity += $inc.stockQuantity;
    return { modifiedCount: product ? 1 : 0 };
  });
  mock.method(Order.prototype, "save", async function () {
    const paymentId = this.paymentResult?.paymentId;
    if (
      paymentId &&
      saved.some((order) => order.paymentResult?.paymentId === paymentId)
    ) {
      throw Object.assign(new Error("duplicate"), { code: 11000 });
    }
    await this.validate();
    saved.push(this);
    return this;
  });
  mock.method(razorpay.orders, "create", async (options) => {
    const order = { id: `order_${razorpayOrders.size + 1}`, ...options };
    razorpayOrders.set(order.id, order);
    return order;
  });
  mock.method(razorpay.orders, "fetch", async (id) => razorpayOrders.get(id));
  mock.method(console, "error", () => {});
});

afterEach(() => mock.restoreAll());

const call = async (handler, body, user = customer) => {
  const res = { statusCode: 200, body: undefined };
  res.status = (code) => ((res.statusCode = code), res);
  res.json = (value) => ((res.body = value), res);
  await handler({ body, user, params: {} }, res);
  return res;
};

const line = (product, quantity = 1, selectedSize = "M") => ({
  product: String(product._id),
  selectedSize,
  quantity,
});

const placeCod = (orderItems, extra = {}) =>
  call(createOrder, {
    orderItems,
    shippingAddress,
    paymentMethod: "cash_on_delivery",
    ...extra,
  });

const pay = async (orderItems) => {
  const { body } = await call(createOrder, {
    orderItems,
    shippingAddress,
    paymentMethod: "razorpay",
  });
  const razorpay_order_id = body.razorpayOrderId;
  const razorpay_payment_id = `pay_${razorpay_order_id}`;
  return {
    razorpay_order_id,
    razorpay_payment_id,
    razorpay_signature: crypto
      .createHmac("sha256", process.env.RAZORPAY_KEY_SECRET)
      .update(`${razorpay_order_id}|${razorpay_payment_id}`)
      .digest("hex"),
  };
};

test("prices come from the database, not from the browser", async () => {
  const res = await placeCod([{ ...line(shirt, 2), price: 1 }], {
    itemsPrice: 1,
    shippingPrice: 0,
    taxPrice: 0,
    totalPrice: 1,
  });

  assert.equal(res.statusCode, 201);
  assert.equal(res.body.orderItems[0].price, 200);
  assert.equal(res.body.itemsPrice, 400);
  assert.equal(res.body.shippingPrice, 40);
  assert.equal(res.body.taxPrice, 60);
  assert.equal(res.body.totalPrice, 500);
  assert.equal(shirt.stockQuantity, 3);
});

test("shipping is free above 500", async () => {
  const res = await placeCod([line(jacket)]);

  assert.equal(res.body.shippingPrice, 0);
  assert.equal(res.body.totalPrice, 1150);
});

for (const quantity of [0, -3, 1.5, "2"]) {
  test(`quantity ${JSON.stringify(quantity)} is rejected`, async () => {
    const res = await placeCod([line(shirt, quantity)]);
    assert.equal(res.statusCode, 400);
    assert.equal(saved.length, 0);
  });
}

test("a size the product does not have is rejected", async () => {
  const res = await placeCod([line(shirt, 1, "XXL")]);
  assert.equal(res.statusCode, 400);
});

test("stock is taken for every item or for none", async () => {
  const res = await placeCod([line(shirt, 2), line(jacket, 2)]);

  assert.equal(res.statusCode, 400);
  assert.equal(shirt.stockQuantity, 5);
  assert.equal(jacket.stockQuantity, 1);
});

test("two sizes of one product share its stock", async () => {
  const res = await placeCod([line(shirt, 3, "M"), line(shirt, 3, "L")]);

  assert.equal(res.statusCode, 400);
  assert.equal(shirt.stockQuantity, 5);
});

for (const paymentMethod of ["paypal", undefined]) {
  test(`payment method ${paymentMethod} is rejected`, async () => {
    const res = await placeCod([line(shirt)], { paymentMethod });

    assert.equal(res.statusCode, 400);
    assert.equal(saved.length, 0);
    assert.equal(shirt.stockQuantity, 5);
  });
}

test("cash on delivery orders are not marked as paid", async () => {
  const res = await placeCod([line(shirt)]);

  assert.equal(res.statusCode, 201);
  assert.equal(res.body.isPaid, false);
});

test("an older PayPal order can still be updated", async () => {
  const order = Order.hydrate({
    _id: new mongoose.Types.ObjectId(),
    paymentMethod: "paypal",
    shippingAddress,
  });
  order.status = "Delivered";

  const errors = order.validateSync()?.errors ?? {};
  assert.equal(errors.paymentMethod, undefined);
});

test("an incomplete address is rejected before payment starts", async () => {
  const res = await placeCod([line(shirt)], {
    paymentMethod: "razorpay",
    shippingAddress: {},
  });

  assert.equal(res.statusCode, 400);
  assert.equal(razorpayOrders.size, 0);
});

test("a Razorpay payment creates one paid order", async () => {
  const items = [line(shirt, 2)];
  const payment = await pay(items);
  const body = { orderItems: items, shippingAddress, ...payment };

  const first = await call(verifyPayment, body);
  assert.equal(first.statusCode, 201);
  assert.equal(first.body.isPaid, true);
  assert.equal(first.body.totalPrice, 500);
  assert.equal(
    first.body.paymentResult.paymentId,
    payment.razorpay_payment_id,
  );
  assert.equal(shirt.stockQuantity, 3);

  const replay = await call(verifyPayment, body);
  assert.equal(replay.statusCode, 409);
  assert.equal(saved.length, 1);
  assert.equal(shirt.stockQuantity, 3);
});

test("a cheap payment cannot be used for other items", async () => {
  const payment = await pay([line(shirt)]);
  const res = await call(verifyPayment, {
    orderItems: [line(jacket)],
    shippingAddress,
    ...payment,
  });

  assert.equal(res.statusCode, 400);
  assert.equal(saved.length, 0);
});

test("a payment cannot be used by another customer", async () => {
  const items = [line(shirt)];
  const payment = await pay(items);
  const body = { orderItems: items, shippingAddress, ...payment };

  assert.equal((await call(verifyPayment, body, stranger)).statusCode, 400);
});

test("a wrong or missing signature is rejected", async () => {
  const items = [line(shirt)];
  const payment = await pay(items);
  const body = { orderItems: items, shippingAddress, ...payment };

  for (const razorpay_signature of ["bad", undefined]) {
    const res = await call(verifyPayment, { ...body, razorpay_signature });
    assert.equal(res.statusCode, 400);
  }
});

test("a paid order is kept when stock runs out during payment", async () => {
  const items = [line(jacket)];
  const payment = await pay(items);
  jacket.stockQuantity = 0;

  const res = await call(verifyPayment, {
    orderItems: items,
    shippingAddress,
    ...payment,
  });

  assert.equal(res.statusCode, 201);
  assert.equal(jacket.stockQuantity, 0);
});

test("orders are looked up for the signed-in customer only", async () => {
  const query = { populate: () => query, then: (resolve) => resolve(null) };
  const findOne = mock.method(Order, "findOne", () => query);
  const res = { status: (code) => ((res.statusCode = code), res), json() {} };

  await getOrderById({ params: { id: "o1" }, user: stranger }, res);

  assert.deepEqual(findOne.mock.calls[0].arguments[0], {
    _id: "o1",
    user: stranger._id,
  });
  assert.equal(res.statusCode, 404);
});
