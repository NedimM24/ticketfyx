import { pool } from './pool';

// Need to tell TS about the ticket
type Comment = {
    id: number;
    comment: string;
    comment_creation_date: Date;
    creator: number;
    creator_email: string;
    ticket_id: number
}

//CREATE

//QUERY TO ADD A NEW COMMENT TO THE DB
export async function newComment(
    comment: string,
    creator: number,
    ticket_id: number
): Promise<boolean> {
    const result = await pool.query(
        `INSERT INTO comments (comment, creator, ticket_id)
         SELECT $1, $2, id FROM tickets WHERE id = $3`,
        [comment, creator, ticket_id]
    );
    return result.rowCount === 1;
}

//READ

//QUERY TO PRINT ALL COMMENTS BASED ON TICKET ID, SORTED BY NEWEST COMMENT FIRST
//CREATE A RESULT OBJECT FROM THE QUERY THEN RETURN ITS ROWS WHICH CONTAIN COMMENTS
//THIS QUERY IS USED IN TICKETCONTROLLER  
export async function printCommentsByTicketId(
    ticket_id: number
): Promise <Comment[]>{
    const result = await pool.query(
        `SELECT comments .*, users.email AS creator_email
          FROM comments 
          JOIN users ON comments.creator = users.id
          WHERE comments.ticket_id = $1 
          ORDER BY comments.comment_creation_date DESC`,
          [ticket_id]
    )
    return result.rows;
}

export async function deleteCommentById(commentId: number, ticketId: number): Promise<boolean> {
    const result = await pool.query(
        'DELETE FROM comments WHERE id = $1 AND ticket_id = $2',
        [commentId, ticketId]
    );
    return result.rowCount === 1;
}
