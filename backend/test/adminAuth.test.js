import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";

process.env.JWT_SECRET = "test-secret";

const { default: bcrypt } = await import("bcryptjs");
const { default: jwt } = await import("jsonwebtoken");
const { default: Admin } = await import("../models/Admin.js");
const { loginAdmin, protectAdmin } = await import(
  "../controllers/adminController.js"
);

const mockRes = () => {
  const res = { statusCode: 200, body: undefined, cookies: {} };
  res.status = (code) => ((res.statusCode = code), res);
  res.json = (body) => ((res.body = body), res);
  res.cookie = (name, value) => ((res.cookies[name] = value), res);
  return res;
};

const tokenFor = (id) => jwt.sign({ id }, process.env.JWT_SECRET);

afterEach(() => mock.restoreAll());

test("protectAdmin rejects a valid token that is not an admin's", async () => {
  mock.method(Admin, "findById", () => ({ select: async () => null }));
  const next = mock.fn();
  const res = mockRes();

  await protectAdmin({ cookies: { token: tokenFor("customer") } }, res, next);

  assert.equal(res.statusCode, 403);
  assert.equal(next.mock.callCount(), 0);
});

test("protectAdmin lets an admin through", async () => {
  const admin = { _id: "a1", name: "Admin" };
  mock.method(Admin, "findById", () => ({ select: async () => admin }));
  const next = mock.fn();
  const req = { cookies: { token: tokenFor("a1") } };

  await protectAdmin(req, mockRes(), next);

  assert.equal(next.mock.callCount(), 1);
  assert.equal(req.admin, admin);
});

test("loginAdmin never puts the JWT secret in an error response", async () => {
  mock.method(console, "error", () => {});
  mock.method(Admin, "findOne", async () => {
    throw new Error("database down");
  });
  const res = mockRes();

  await loginAdmin({ body: { email: "a@b.co", password: "pw" } }, res);

  assert.equal(res.statusCode, 500);
  assert.ok(!JSON.stringify(res.body).includes(process.env.JWT_SECRET));
});

test("loginAdmin rejects query operators instead of querying with them", async () => {
  const findOne = mock.method(Admin, "findOne", async () => null);
  const res = mockRes();

  await loginAdmin({ body: { email: { $gt: "" }, password: "pw" } }, res);

  assert.equal(res.statusCode, 400);
  assert.equal(findOne.mock.callCount(), 0);
});

test("loginAdmin does not return the password hash", async () => {
  const password = await bcrypt.hash("pw", 4);
  mock.method(Admin, "findOne", async () => ({
    _id: "a1",
    name: "Admin",
    email: "a@b.co",
    role: "admin",
    password,
  }));
  const res = mockRes();

  await loginAdmin({ body: { email: "a@b.co", password: "pw" } }, res);

  assert.equal(res.body.success, true);
  assert.equal(res.body.admin.email, "a@b.co");
  assert.ok(!JSON.stringify(res.body).includes(password));
  assert.ok(res.cookies.token);
});
