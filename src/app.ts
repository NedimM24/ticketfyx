import express from 'express';
import { configureSecurity, csrfProtection } from './security';
import router from './routes/indexRouter';
import 'dotenv/config';
import { pool } from './db/pool';
import flash from 'connect-flash';
import "./config/passport";
import path from "path";

import session from 'express-session';
import passport from 'passport';

const pgSession = require("connect-pg-simple")(session);

const app = express();
const sessionSecret = process.env.SESSION_SECRET;
if (!sessionSecret?.trim()) {
    throw new Error("SESSION_SECRET must be set to a non-empty value before startup.");
}

const production = process.env.NODE_ENV === 'production';
configureSecurity(app, production, process.env.TRUSTED_PROXY_CIDRS);
const PORT = process.env.PORT || 3000;

app.use(express.static(path.join(__dirname, "../public")));
app.use(express.urlencoded({ extended: true }));

app.use(session({
    store: new pgSession({
        pool,
        tableName: "session",
        createTableIfMissing: true
    }),
    secret: sessionSecret,
    resave: false,
    saveUninitialized: false,
    cookie: {
        httpOnly: true,
        sameSite: 'lax',
        secure: production,
        maxAge: 30 * 24 * 60 * 60 * 1000
    }
}));

app.use(csrfProtection);
app.use(flash());
app.use(passport.initialize());
app.use(passport.session());


app.set('view engine', 'ejs');
app.set('views', './views');

app.use('/', router);

if (require.main === module) {
    app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
}

export default app;
