import crypto from "crypto";
import jwt from "jsonwebtoken";
import bcrypt from "bcryptjs";
import dotenv from "dotenv";
import User from "../models/User.js";
import { OAuth2Client } from "google-auth-library";
import nodemailer from "nodemailer";

dotenv.config();
const JWT_SECRET = process.env.JWT_SECRET;
const googleClient = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);

let transporter = null;
const getTransporter = () => {
  if (!transporter) {
    transporter = nodemailer.createTransport({
      service: "gmail",
      auth: {
        user: process.env.EMAIL_USER,
        pass: process.env.EMAIL_PASS,
      },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000,
    });
  }
  return transporter;
};

const MAX_OTP_ATTEMPTS = 5;
const OTP_LIFETIME_MS = 10 * 60 * 1000;
const PRIVATE_USER_FIELDS =
  "-password -otp -otpExpiry -otpAttempts -isForgotPassword";

const resetCookieOptions = {
  httpOnly: true,
  secure: true,
  sameSite: "none",
  path: "/api/auth/reset-password",
};

const generateOtp = () => crypto.randomInt(1000, 10000).toString();

const publicUser = (user) => ({
  _id: user._id,
  name: user.name,
  email: user.email,
  shippingAddress: user.shippingAddress,
});

const startOtp = (user) => {
  user.otp = generateOtp();
  user.otpExpiry = new Date(Date.now() + OTP_LIFETIME_MS);
  user.otpAttempts = 0;
  return user.otp;
};

const clearOtp = (user) => {
  user.otp = null;
  user.otpExpiry = null;
  user.otpAttempts = 0;
};

/**
 * Checks a code and counts the attempt. The attempt is counted in the database
 * before comparing, so parallel guesses cannot get past the limit.
 * Returns { user } on success or { error } with the message to show.
 */
const checkOtp = async (userId, otp) => {
  const user = await User.findOneAndUpdate(
    { _id: userId, otpAttempts: { $not: { $gte: MAX_OTP_ATTEMPTS } } },
    { $inc: { otpAttempts: 1 } },
    { new: true },
  );
  if (!user) {
    return { error: "Too many wrong attempts. Please request a new OTP." };
  }
  if (!user.otp || user.otp !== otp) {
    return { error: "Invalid OTP" };
  }
  if (user.otpExpiry < Date.now()) {
    return { error: "OTP has expired. Please resend." };
  }
  return { user };
};

/** Auth bodies are flat strings; anything else could be a MongoDB operator. */
export const textFieldsOnly = (req, res, next) => {
  const values = Object.values(req.body ?? {});
  if (values.some((value) => typeof value !== "string")) {
    return res
      .status(400)
      .json({ success: false, message: "Invalid request data" });
  }
  next();
};

const sendOtpEmail = async (subject, email, otp) => {
  const mailTransporter = getTransporter();
  await mailTransporter.sendMail({
    from: `"Flaire" <${process.env.EMAIL_USER}>`,
    to: email,
    subject: subject,
    html: `
      <div style="font-family: 'Segoe UI', Arial, sans-serif; max-width: 480px; margin: 0 auto; padding: 32px; background: #18181b; border-radius: 16px; color: #fff;">
        <h2 style="text-align: center; margin-bottom: 8px;">Welcome to Flaire ✨</h2>
        <p style="text-align: center; color: #a1a1aa; font-size: 14px;">Use the code below to ${subject}</p>
        <div style="text-align: center; margin: 32px 0;">
          <span style="font-size: 36px; font-weight: bold; letter-spacing: 12px; background: linear-gradient(135deg, #ec4899, #f97316); -webkit-background-clip: text; -webkit-text-fill-color: transparent; padding: 16px 24px;">${otp}</span>
        </div>
        <p style="text-align: center; color: #71717a; font-size: 12px;">This code expires in 10 minutes. Do not share it with anyone.</p>
      </div>
    `,
  });
};

export const signup = async (req, res) => {
  try {
    const { name, email, password } = req.body;

    if (!name || !email || !password) {
      return res
        .status(400)
        .json({ success: false, message: "All fields are required" });
    }

    const existingUser = await User.findOne({ email });
    if (existingUser) {
      // If user exists but is not verified, resend OTP
      if (!existingUser.isVerified) {
        const otp = startOtp(existingUser);
        await existingUser.save();

        await sendOtpEmail("Verify Your Flaire Account", email, otp);

        return res.status(200).json({
          success: true,
          message: "OTP resent to your email",
          otpSent: true,
          email,
        });
      }
      return res.status(400).json({
        success: false,
        message: "Email is already registered. Login instead",
      });
    }

    const hashedPassword = await bcrypt.hash(password, 10);

    const newUser = new User({
      name,
      email,
      password: hashedPassword,
      isVerified: false,
    });
    const otp = startOtp(newUser);
    await newUser.save();

    await sendOtpEmail("Verify Your Flaire Account", email, otp);

    res.status(201).json({
      success: true,
      message: "OTP sent to your email",
      otpSent: true,
      email,
    });
  } catch (error) {
    console.error("Signup Error:", error);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

export const login = async (req, res) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res
        .status(400)
        .json({ success: false, message: "Email and password are required" });
    }

    const user = await User.findOne({ email });
    if (!user) {
      return res
        .status(401)
        .json({ success: false, message: "Invalid email or password" });
    }

    if (!user.isVerified) {
      return res
        .status(403)
        .json({ success: false, message: "Please verify your email first" });
    }

    if (!user.password) {
      return res.status(400).json({
        success: false,
        message: "This account uses Google. Please sign in with Google.",
      });
    }

    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      return res
        .status(401)
        .json({ success: false, message: "Invalid email or password" });
    }

    const token = jwt.sign({ id: user._id, email: user.email }, JWT_SECRET, {
      expiresIn: "1h",
    });

    res.cookie("token", token, {
      httpOnly: true,
      secure: true,
      sameSite: "none",
      path: "/",
      maxAge: 7 * 24 * 60 * 60 * 1000,
    });

    res.json({
      success: true,
      message: "Login successful",
      user: publicUser(user),
    });
  } catch (error) {
    console.error("Login Error:", error);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

export const logout = (req, res) => {
  res.clearCookie("token", {
    httpOnly: true,
    secure: true,
    sameSite: "none",
    path: "/",
  });
  res.json({ success: true, message: "Logged out successfully" });
};

export const me = async (req, res) => {
  const token = req.cookies.token;

  if (!token) {
    return res
      .status(401)
      .json({ success: false, message: "Not authenticated" });
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    const user = await User.findById(decoded.id).select(PRIVATE_USER_FIELDS);

    if (!user) {
      return res
        .status(404)
        .json({ success: false, message: "User not found" });
    }

    res.json({ success: true, user });
  } catch (error) {
    res
      .status(401)
      .json({ success: false, message: "Invalid or expired token" });
  }
};

export const protect = async (req, res, next) => {
  const token = req.cookies.token;

  if (!token) {
    return res
      .status(401)
      .json({ success: false, message: "No Signup / Login detected" });
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    const user = await User.findById(decoded.id).select(PRIVATE_USER_FIELDS);
    if (!user) {
      return res
        .status(401)
        .json({ success: false, message: "Signup / Login Expired" });
    }
    req.user = user;
    next();
  } catch (error) {
    res.status(401).json({ success: false, message: "Signup / Login Expired" });
  }
};

export const googleLogin = async (req, res) => {
  try {
    const { credential } = req.body;

    if (!credential) {
      return res
        .status(400)
        .json({ success: false, message: "Google credential is required" });
    }

    const ticket = await googleClient.verifyIdToken({
      idToken: credential,
      audience: process.env.GOOGLE_CLIENT_ID,
    });
    const payload = ticket.getPayload();
    const { sub: googleId, email, name, picture } = payload;

    let user = await User.findOne({ googleId });

    if (!user) {
      user = await User.findOne({ email });
      if (user) {
        // Nobody has proved they own this address yet, so a password set at
        // signup may be a stranger's. Google sign-in replaces it.
        if (!user.isVerified) {
          user.password = undefined;
          clearOtp(user);
        }
        user.googleId = googleId;
        user.isVerified = true;
        await user.save();
      } else {
        user = await User.create({ name, email, googleId, isVerified: true });
      }
    }

    const token = jwt.sign({ id: user._id, email: user.email }, JWT_SECRET, {
      expiresIn: "1h",
    });

    res.cookie("token", token, {
      httpOnly: true,
      secure: true,
      sameSite: "none",
      path: "/",
      maxAge: 7 * 24 * 60 * 60 * 1000,
    });

    res.json({
      success: true,
      message: "Google login successful",
      user: publicUser(user),
    });
  } catch (error) {
    console.error("Google Login Error:", error);
    res
      .status(500)
      .json({ success: false, message: "Google authentication failed" });
  }
};

export const verifyOtp = async (req, res) => {
  try {
    const { email, otp } = req.body;

    if (!email || !otp) {
      return res
        .status(400)
        .json({ success: false, message: "Email and OTP are required" });
    }

    const account = await User.findOne({ email });
    if (!account) {
      return res
        .status(404)
        .json({ success: false, message: "User not found" });
    }

    const { user, error } = await checkOtp(account._id, otp);
    if (error) {
      return res.status(401).json({ success: false, message: error });
    }

    user.isVerified = true;
    clearOtp(user);
    await user.save();

    const token = jwt.sign({ id: user._id, email: user.email }, JWT_SECRET, {
      expiresIn: "1h",
    });

    res.cookie("token", token, {
      httpOnly: true,
      secure: true,
      sameSite: "none",
      path: "/",
      maxAge: 7 * 24 * 60 * 60 * 1000,
    });

    res.status(200).json({
      success: true,
      message: "Email verified successfully",
      user: { id: user._id, name: user.name, email: user.email },
    });
  } catch (error) {
    console.error("Verify OTP Error:", error);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

export const resendOtp = async (req, res) => {
  try {
    const { email } = req.body;

    if (!email) {
      return res
        .status(400)
        .json({ success: false, message: "Email is required" });
    }

    const user = await User.findOne({ email });
    if (!user) {
      return res
        .status(404)
        .json({ success: false, message: "User not found" });
    }

    if (user.isVerified) {
      return res
        .status(400)
        .json({ success: false, message: "Email is already verified" });
    }

    const otp = startOtp(user);
    await user.save();

    await sendOtpEmail("Verify Your Flaire Account", email, otp);

    res.status(200).json({
      success: true,
      message: "OTP resent to your email",
    });
  } catch (error) {
    console.error("Resend OTP Error:", error);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

export const forgotPassword = async (req, res) => {
  try {
    const { email } = req.body;

    if (!email) {
      return res
        .status(400)
        .json({ success: false, message: "Email is required" });
    }

    const user = await User.findOne({ email });
    if (!user) {
      return res
        .status(404)
        .json({ success: false, message: "User not found" });
    }

    const otp = startOtp(user);
    await user.save();

    await sendOtpEmail("Forgot Password", email, otp);

    res.status(200).json({
      success: true,
      message: "OTP sent to your email",
    });
  } catch (error) {
    console.error("Forgot Password Error:", error);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

export const VerifyForgotPasswordOtp = async (req, res) => {
  try {
    const { email, otp } = req.body;

    if (!email || !otp) {
      return res
        .status(400)
        .json({ success: false, message: "Email and OTP are required" });
    }

    const account = await User.findOne({ email });
    if (!account) {
      return res
        .status(404)
        .json({ success: false, message: "User not found" });
    }

    const { user, error } = await checkOtp(account._id, otp);
    if (error) {
      return res.status(401).json({ success: false, message: error });
    }

    user.isForgotPassword = true;
    clearOtp(user);
    await user.save();

    // Only the browser that entered the code may set the new password.
    const resetToken = jwt.sign(
      { id: user._id, purpose: "password-reset" },
      JWT_SECRET,
      { expiresIn: "10m" },
    );
    res.cookie("resetToken", resetToken, {
      ...resetCookieOptions,
      maxAge: OTP_LIFETIME_MS,
    });

    res.status(200).json({
      success: true,
      message: "OTP verified successfully",
      user: { id: user._id, name: user.name, email: user.email },
    });
  } catch (error) {
    console.error("Verify OTP Error:", error);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

const ownsResetToken = (req, user) => {
  try {
    const decoded = jwt.verify(req.cookies.resetToken, JWT_SECRET);
    return decoded.purpose === "password-reset" && user._id.equals(decoded.id);
  } catch {
    return false;
  }
};

export const resetPassword = async (req, res) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res
        .status(400)
        .json({ success: false, message: "Email and password are required" });
    }

    const user = await User.findOne({ email });
    if (!user) {
      return res
        .status(404)
        .json({ success: false, message: "User not found" });
    }

    if (!user.isForgotPassword || !ownsResetToken(req, user)) {
      return res.status(403).json({
        success: false,
        message: "Please verify the OTP sent to your email first",
      });
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    user.password = hashedPassword;
    user.isForgotPassword = false;
    clearOtp(user);
    await user.save();
    res.clearCookie("resetToken", resetCookieOptions);

    res.status(200).json({
      success: true,
      message: "Password reset successful",
    });
  } catch (error) {
    console.error("Reset Password Error:", error);
    res.status(500).json({ success: false, message: "Server error" });
  }
};
