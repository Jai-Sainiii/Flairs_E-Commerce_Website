import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";

process.env.JWT_SECRET = "test-secret";

const { default: bcrypt } = await import("bcryptjs");
const { default: jwt } = await import("jsonwebtoken");
const { default: nodemailer } = await import("nodemailer");
const { default: User } = await import("../models/User.js");
const auth = await import("../middlewares/authMiddleware.js");

const mockRes = () => {
  const res = { statusCode: 200, body: undefined, cookies: {} };
  res.status = (code) => ((res.statusCode = code), res);
  res.json = (body) => ((res.body = body), res);
  res.cookie = (name, value) => ((res.cookies[name] = value), res);
  res.clearCookie = (name) => (delete res.cookies[name], res);
  return res;
};

const call = async (handler, body, cookies = {}) => {
  const res = mockRes();
  await handler({ body, cookies }, res);
  return res;
};

let user;
const sent = [];

// One in-memory user stands in for the collection.
beforeEach(async () => {
  sent.length = 0;
  user = new User({
    name: "Asha",
    email: "asha@example.com",
    password: await bcrypt.hash("old-password", 4),
    isVerified: true,
  });
  mock.method(User, "findOne", async () => user);
  mock.method(User, "findOneAndUpdate", async (filter, update) => {
    const limit = filter.otpAttempts.$not.$gte;
    if (user.otpAttempts >= limit) return null;
    user.otpAttempts += update.$inc.otpAttempts;
    return user;
  });
  mock.method(User.prototype, "save", async function () {
    return this;
  });
  mock.method(nodemailer, "createTransport", () => ({
    sendMail: async (mail) => sent.push(mail),
  }));
});

afterEach(() => mock.restoreAll());

const requestReset = async () => {
  await call(auth.forgotPassword, { email: user.email });
  return user.otp;
};

const wrongCode = (otp) => (otp === "1234" ? "4321" : "1234");

test("password reset works for the browser that entered the code", async () => {
  const otp = await requestReset();
  assert.match(otp, /^\d{4}$/);
  assert.equal(sent.length, 1);

  const verified = await call(auth.VerifyForgotPasswordOtp, {
    email: user.email,
    otp,
  });
  assert.equal(verified.statusCode, 200);

  const reset = await call(
    auth.resetPassword,
    { email: user.email, password: "new-password" },
    verified.cookies,
  );
  assert.equal(reset.statusCode, 200);
  assert.ok(await bcrypt.compare("new-password", user.password));
});

test("someone else cannot finish a reset the owner started", async () => {
  const otp = await requestReset();
  await call(auth.VerifyForgotPasswordOtp, { email: user.email, otp });

  const noCookie = await call(auth.resetPassword, {
    email: user.email,
    password: "attacker",
  });
  const loginToken = await call(
    auth.resetPassword,
    { email: user.email, password: "attacker" },
    { resetToken: jwt.sign({ id: user._id }, process.env.JWT_SECRET) },
  );

  assert.equal(noCookie.statusCode, 403);
  assert.equal(loginToken.statusCode, 403);
  assert.ok(await bcrypt.compare("old-password", user.password));
});

test("a reset token only works once", async () => {
  const otp = await requestReset();
  const { cookies } = await call(auth.VerifyForgotPasswordOtp, {
    email: user.email,
    otp,
  });
  const body = { email: user.email, password: "new-password" };

  assert.equal((await call(auth.resetPassword, body, cookies)).statusCode, 200);
  assert.equal((await call(auth.resetPassword, body, cookies)).statusCode, 403);
});

test("the right code stops working after five wrong guesses", async () => {
  const otp = await requestReset();
  for (let i = 0; i < 5; i++) {
    const res = await call(auth.VerifyForgotPasswordOtp, {
      email: user.email,
      otp: wrongCode(otp),
    });
    assert.equal(res.body.message, "Invalid OTP");
  }

  const locked = await call(auth.VerifyForgotPasswordOtp, {
    email: user.email,
    otp,
  });
  assert.equal(locked.statusCode, 401);
  assert.match(locked.body.message, /Too many/);

  const fresh = await requestReset();
  const retry = await call(auth.VerifyForgotPasswordOtp, {
    email: user.email,
    otp: fresh,
  });
  assert.equal(retry.statusCode, 200);
});

test("an expired code is rejected", async () => {
  const otp = await requestReset();
  user.otpExpiry = new Date(Date.now() - 1000);

  const res = await call(auth.VerifyForgotPasswordOtp, {
    email: user.email,
    otp,
  });

  assert.equal(res.statusCode, 401);
  assert.match(res.body.message, /expired/);
});

test("login returns the profile without private fields", async () => {
  const res = await call(auth.login, {
    email: user.email,
    password: "old-password",
  });

  assert.deepEqual(Object.keys(res.body.user).sort(), [
    "_id",
    "email",
    "name",
    "shippingAddress",
  ]);
  assert.ok(res.cookies.token);
});

test("password login on a Google-only account explains what to do", async () => {
  user.password = undefined;
  const res = await call(auth.login, { email: user.email, password: "x" });

  assert.equal(res.statusCode, 400);
  assert.match(res.body.message, /Google/);
});

test("protect rejects a token whose user no longer exists", async () => {
  mock.method(User, "findById", () => ({ select: async () => null }));
  const next = mock.fn();
  const res = mockRes();
  const token = jwt.sign({ id: user._id }, process.env.JWT_SECRET);

  await auth.protect({ cookies: { token } }, res, next);

  assert.equal(res.statusCode, 401);
  assert.equal(next.mock.callCount(), 0);
});

test("textFieldsOnly blocks query operators and allows normal bodies", () => {
  const next = mock.fn();
  const blocked = mockRes();

  auth.textFieldsOnly({ body: { email: { $gt: "" } } }, blocked, next);
  assert.equal(blocked.statusCode, 400);
  assert.equal(next.mock.callCount(), 0);

  auth.textFieldsOnly({ body: { email: "a@b.co" } }, mockRes(), next);
  auth.textFieldsOnly({ body: undefined }, mockRes(), next);
  assert.equal(next.mock.callCount(), 2);
});
