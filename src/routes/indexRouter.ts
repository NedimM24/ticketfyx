import { attemptLimit } from '../security';
import express from 'express';
import passport from 'passport';

import { home } from '../controllers/homeController';
import { showForm, addNewUser, showLoginForm, showDevRegisterForm, setRoleToDeveloper } from '../controllers/authController';

import { showNewTicketForm,
          addNewTicket,
          showTicketPage,
          handleUpdateTicketStatus,
          handleUpdateTicketPriority,
          handleDeleteTicketById,
          handleUpdateAssignedDev
} from '../controllers/ticketController';

import { handleDeleteCommentById, insertNewComment

 } from '../controllers/commentsController';  

import { isAuth, isAdmin, isWorker, isDevOrAdmin } from './authMiddleware';

const router = express.Router();

router.post('/login', attemptLimit(15),
    passport.authenticate('local', {
        successRedirect: '/',
        failureRedirect: '/login',
        failureFlash: true
    })
);

//CREATE ROUTES
router.post('/register', attemptLimit(5), addNewUser);
router.post("/devRegister", isAuth, isWorker, attemptLimit(15), attemptLimit(5, true), setRoleToDeveloper);
router.post('/newTicket', isAuth, addNewTicket);
router.post('/comment/:id', isAuth, insertNewComment);

//READ ROUTES
router.get('/', isAuth, home);
router.get('/register', showForm);
router.get('/login', showLoginForm);
router.get("/devRegister", isAuth, isWorker, showDevRegisterForm);
router.get('/newTicket', isAuth, showNewTicketForm);
router.get('/ticketPage/:id', isAuth, showTicketPage);

//UPDATE ROUTES
router.post('/ticket/:id/status', isDevOrAdmin,  handleUpdateTicketStatus);
router.post('/ticket/:id/priority', isDevOrAdmin,  handleUpdateTicketPriority);
router.post('/ticketPage/:id/assign', isAdmin, handleUpdateAssignedDev);

//DELETE ROUTES
router.post('/ticketPage/:id/delete', isAdmin, handleDeleteTicketById);
router.post('/ticketPage/:ticketId/comments/:commentId/delete', isAdmin, handleDeleteCommentById);


//LOGOUT
router.post("/log-out", isAuth, (req, res, next) => {
  req.logout((err) => {
    if (err) {
      return next(err);
    }
    res.redirect("/");
  });
});

export default router;

