import type { Request, Response } from 'express';
import { body, validationResult } from 'express-validator';
import { newTicket, 
            getTicketById,
            updateTicketStatus,
            updateTicketPriority,
            deleteTicketById,
            updateAssignedDev
        } from '../db/ticketQueries';

import { printCommentsByTicketId } from '../db/commentQueries';
import { getAllDevs } from '../db/authQueries';
import { resourceId } from './resourceId';

const priorities = ['low', 'medium', 'high', 'critical'];
const statuses = ['open', 'in progress', 'testing', 'resolved'];

// Need to tell TS about the user
type AuthenticatedUser = {
    id: number;
    role: string;
}

const titleLengthError = 'Title must be between 3 and 30 chars';
const issueLengthError = 'Issue must be between 10 and 300 chars';
const priorityError = 'Invalid priority'

//BASIC VALIDATION FOR TICKET FORM. LENGTH AND PRIORITY RADIO BUTTONS
const validateTicket = [
    body('title').trim()
        .isLength({min: 3, max: 30}).withMessage(titleLengthError),
    body('description').trim()
        .isLength({min: 10, max: 300}).withMessage(issueLengthError),
    body('priority')
        .isString().bail().isIn(priorities).withMessage(priorityError)
]

//GRABS USER INFO FROM THE FORM ALONG WITH THE CREATOR ID TO USE AS ARGUEMENTS
//IF THE NEW TICKET QUERY PASSES, USER IS REDIRECTED TO THE HOME PAGE
export const addNewTicket = [
    ...validateTicket,
    async (req: Request, res: Response) => {
        const errors = validationResult(req);
        if(!errors.isEmpty()){
            return res.status(400).render('newTicketForm', {
                errors: errors.array(), 
            });
        }
        const { title, description, priority } = req.body;
        const user = req.user as AuthenticatedUser;
        const creator = user.id;

        try {
            await newTicket(title, description, priority, creator);
            res.redirect('/');
        } catch (error) {
            return res.status(500).render('newTicketForm', {
                errors: [{msg: "Oops, something went wrong. Please try again."}]
            })
        }
    }]

//RENDERS THE NEW TICKET FORM
export function showNewTicketForm(req: Request, res: Response){
    res.render('newTicketForm');
}

export async function showTicketPage(req: Request, res: Response) {
    const ticketId = resourceId(req.params.id);
    if (!ticketId) return res.sendStatus(400);
    return renderTicketPage(req, res, ticketId);
}

export async function renderTicketPage(req: Request, res: Response, ticketId: number) {
    const clickedTicket = await getTicketById(ticketId);
    if (!clickedTicket) return res.sendStatus(404);

    const user = req.user as AuthenticatedUser;
    const comments = await printCommentsByTicketId(ticketId);
    const devs = user.role === 'admin' ? await getAllDevs() : [];
    res.render('ticketPage', { clickedTicket, comments, user, devs });
}

export async function handleUpdateTicketStatus(req: Request, res: Response) {
    const ticketId = resourceId(req.params.id);
    const status = req.body.status;
    if (!ticketId || typeof status !== 'string' || !statuses.includes(status)) {
        return res.sendStatus(400);
    }
    if (!await updateTicketStatus(ticketId, status)) return res.sendStatus(404);
    res.redirect(`/ticketPage/${ticketId}`);
}

export async function handleUpdateTicketPriority(req: Request, res: Response) {
    const ticketId = resourceId(req.params.id);
    const priority = req.body.priority;
    if (!ticketId || typeof priority !== 'string' || !priorities.includes(priority)) {
        return res.sendStatus(400);
    }
    if (!await updateTicketPriority(ticketId, priority)) return res.sendStatus(404);
    res.redirect(`/ticketPage/${ticketId}`);
}

export async function handleDeleteTicketById(req: Request, res: Response) {
    const ticketId = resourceId(req.params.id);
    if (!ticketId) return res.sendStatus(400);
    try {
        if (!await deleteTicketById(ticketId)) return res.sendStatus(404);
    } catch {
        return res.status(500).send("Something went wrong when deleting the tickets");
    }
    res.redirect('/');
}

export async function handleUpdateAssignedDev(req: Request, res: Response) {
    const ticketId = resourceId(req.params.id);
    const devId = resourceId(req.body.devId);
    if (!ticketId || !devId) return res.sendStatus(400);
    if (!await updateAssignedDev(ticketId, devId)) return res.sendStatus(404);
    res.redirect(`/ticketPage/${ticketId}`);
}
