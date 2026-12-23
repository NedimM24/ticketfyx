import { newComment, deleteCommentById } from "../db/commentQueries";
import type { Request, Response } from 'express';
import { body, validationResult } from 'express-validator';
import { resourceId } from "./resourceId";
import { renderTicketPage } from "./ticketController";

// Need to tell TS about the user
type AuthenticatedUser = {
    id: number;
    role: string;
}

const lengthErr = "Comment must be between 3 and 500 characters."

const validateComment = [
    body('comment').trim()
        .isLength({min: 3, max: 500}).withMessage(lengthErr),
]

export const insertNewComment = [
    ...validateComment,
    async(req: Request, res: Response) => {
        const ticketId = resourceId(req.params.id);
        if (!ticketId) return res.sendStatus(400);
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            res.locals.errors = errors.array();
            return renderTicketPage(req, res.status(400), ticketId);
        }

        const creator = (req.user as AuthenticatedUser).id;
        try {
            if (!await newComment(req.body.comment, creator, ticketId)) return res.sendStatus(404);
        } catch {
            return res.status(500).send('Unable to add comment.');
        }
        res.redirect(`/ticketPage/${ticketId}`);
    }
];

export async function handleDeleteCommentById(req: Request, res: Response) {
    const commentId = resourceId(req.params.commentId);
    const ticketId = resourceId(req.params.ticketId);
    if (!commentId || !ticketId) return res.sendStatus(400);
    try {
        if (!await deleteCommentById(commentId, ticketId)) return res.sendStatus(404);
    } catch {
        return res.status(500).send('Unable to delete comment.');
    }
    res.redirect(`/ticketPage/${ticketId}`);
}
