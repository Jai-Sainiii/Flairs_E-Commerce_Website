import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { updateShippingAddress } from "../controllers/userController.js";
import User from "../models/User.js";

let user;

beforeEach(() => {
  user = new User({ name: "Asha", email: "asha@example.com" });
  mock.method(User.prototype, "save", async function () {
    await this.validate();
    return this;
  });
});

afterEach(() => mock.restoreAll());

const update = async (id, body) => {
  const res = { statusCode: 200, body: undefined };
  res.status = (code) => ((res.statusCode = code), res);
  res.json = (value) => ((res.body = value), res);
  await updateShippingAddress({ user, params: { id }, body }, res);
  return res;
};

test("saves the address and keeps the phone number as typed", async () => {
  const res = await update(user.id, {
    shippingAddress: { city: "Pune", phone: "+91 09876 54321" },
  });

  assert.equal(res.statusCode, 200);
  assert.equal(user.shippingAddress.city, "Pune");
  assert.equal(user.shippingAddress.phone, "+91 09876 54321");
});

test("cannot change anything except the address", async () => {
  await update(user.id, {
    email: "other@example.com",
    isVerified: true,
    shippingAddress: { city: "Pune", isAdmin: true },
  });

  assert.equal(user.email, "asha@example.com");
  assert.equal(user.isVerified, false);
  assert.equal(user.get("shippingAddress.isAdmin"), undefined);
});

test("cannot update someone else's profile", async () => {
  const res = await update(new User().id, { shippingAddress: { city: "X" } });
  assert.equal(res.statusCode, 403);
});

test("an address is required", async () => {
  assert.equal((await update(user.id, {})).statusCode, 400);
  assert.equal((await update(user.id, undefined)).statusCode, 400);
});
