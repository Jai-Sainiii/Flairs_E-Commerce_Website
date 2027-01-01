import express from "express"
import { singleUser, updateShippingAddress } from "../controllers/userController.js"
import { protect } from "../middlewares/authMiddleware.js";

const router = express.Router();

router.get("/profile", protect, singleUser)
router.put("/update/:id", protect, updateShippingAddress)

export default router;