import Cart from "../models/Cart.js";
import Product from "../models/Product.js";

/**
 * The same product can be in the cart in several sizes, so a line is found by
 * product and size. Without a size, the first line for the product is used.
 */
const isLine = (item, productId, size) =>
  item.product.toString() === productId &&
  (size === undefined || item.selectedSize === size);

export const getCart = async (req, res) => {
  try {
    const cart = await Cart.findOne({ user: req.user._id }).populate(
      "items.product",
    );
    if (!cart) return res.json({ message: "Cart is empty", items: [] });
    res.json(cart);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

export const addItemToCart = async (req, res) => {
  const { productId, productSize, quantity } = req.body;

  if (!Number.isInteger(quantity) || quantity < 1) {
    return res.status(400).json({ message: "Invalid quantity" });
  }

  try {
    let cart = await Cart.findOne({ user: req.user._id });
    const product = await Product.findById(productId);
    if (!product) return res.status(404).json({ message: "Product not found" });

    if (!cart) {
      cart = new Cart({ user: req.user._id, items: [] });
    }

    if (!product.productSize.includes(productSize)) {
      return res.status(400).json({ message: "Please select a valid size" });
    }

    const itemIndex = cart.items.findIndex((item) =>
      isLine(item, productId, productSize),
    );

    if (itemIndex > -1) {
      cart.items[itemIndex].quantity += quantity;
    } else {
      cart.items.push({
        product: productId,
        selectedSize: productSize,
        quantity,
      });
    }

    await cart.save();
    res.status(200).json(cart);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

export const updateCartItem = async (req, res) => {
  try {
    const userId = req.user._id;
    const productId = req.params.productId;
    const { action, size } = req.body;

    if (!["increase", "decrease"].includes(action)) {
      return res
        .status(400)
        .json({ message: "Invalid action. Must be 'increase' or 'decrease'" });
    }

    const cart = await Cart.findOne({ user: userId });
    if (!cart) return res.status(404).json({ message: "Cart not found" });

    const itemIndex = cart.items.findIndex((item) =>
      isLine(item, productId, size),
    );

    if (itemIndex === -1) {
      return res.status(404).json({ message: "Item not found in cart" });
    }

    if (action === "increase") {
      cart.items[itemIndex].quantity += 1;
    } else if (action === "decrease") {
      // Allow decreasing to 0 to remove item
      if (cart.items[itemIndex].quantity <= 1) {
        cart.items.splice(itemIndex, 1);
      } else {
        cart.items[itemIndex].quantity -= 1;
      }
    }

    await cart.save();

    const updatedCart = await Cart.findOne({ user: userId }).populate(
      "items.product",
    );
    res.json(updatedCart);
  } catch (err) {
    console.error("Update cart error:", err);
    res.status(500).json({ message: err.message });
  }
};

export const removeCartItem = async (req, res) => {
  try {
    const cart = await Cart.findOne({ user: req.user._id });
    if (!cart) return res.status(404).json({ message: "Cart not found" });

    cart.items = cart.items.filter(
      (item) => !isLine(item, req.params.productId, req.query.size),
    );

    await cart.save();
    res.json(cart);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

export const clearCart = async (req, res) => {
  try {
    const cart = await Cart.findOne({ user: req.user._id });
    if (!cart) return res.status(404).json({ message: "Cart not found" });

    cart.items = [];

    await cart.save();
    res.json(cart);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};
