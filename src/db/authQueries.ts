import { pool } from './pool';

//Create query
export async function registerUser(
    email: string, 
    password: string, 
    ): Promise<void>{
        await pool.query(
            "INSERT INTO users(email, password) values ($1, $2)",
            [email, password],
        );
}

export async function setRoleToDev(id: number): Promise<boolean> {
    const result = await pool.query(
        "UPDATE users SET role = 'developer' WHERE id = $1 AND role = 'worker'",
        [id]
    );
    return result.rowCount === 1;
}

export async function getAllDevs() {
    const result = await pool.query<{ id: number; email: string }>(
        "SELECT id, email FROM users WHERE role = 'developer'"
    );
    return result.rows;
}
