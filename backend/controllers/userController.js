export const singleUser = async (req, res) => {
    // protect already loaded the user without its password and OTP fields.
    res.status(200).json({message: "User got", user: req.user})
}


