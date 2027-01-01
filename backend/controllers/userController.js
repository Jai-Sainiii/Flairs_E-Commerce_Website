import User from "../models/User.js"

export const singleUser = async (req, res) => {
    const user = await User.findById(req.user._id)
    res.status(200).json({message: "User got", user: user})
}

const ADDRESS_FIELDS = [
  "fullName",
  "address",
  "city",
  "postalCode",
  "country",
  "phone",
];

export const updateShippingAddress = async (req, res) => {
  if (!req.user || !req.user._id.equals(req.params.id)) {
    return res
      .status(403)
      .json({ message: "You can only update your own profile" });
  }

  const address = req.body?.shippingAddress;
  if (!address || typeof address !== "object") {
    return res.status(400).json({ message: "Shipping address is required" });
  }

  try {
    for (const field of ADDRESS_FIELDS) {
      if (address[field] !== undefined) {
        req.user.set(`shippingAddress.${field}`, address[field]);
      }
    }
    await req.user.save();
    return res.status(200).json({
      message: "Address saved",
      shippingAddress: req.user.shippingAddress,
    });
  } catch (error) {
    if (error.name === "ValidationError") {
      return res.status(400).json({ message: error.message });
    }
    console.error("Update address error:", error);
    return res.status(500).json({ message: "Could not save the address" });
  }
};
