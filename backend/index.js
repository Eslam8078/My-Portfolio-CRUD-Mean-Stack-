require("dotenv").config();

const app = require("./app");
const { connectDB } = require("./config/db");

const port = Number(process.env.PORT || 3000);

const start = async () => {
    try {
        await connectDB();
        console.log("Database connected");
        app.listen(port, () => console.log(`Server running on http://localhost:${port}`));
    } catch (error) {
        console.error("MongoDB Error:", error.message);
        process.exit(1);
    }
};

start();
