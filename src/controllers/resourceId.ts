// Route parameters and URL-encoded form values must fit PostgreSQL INTEGER.
export function resourceId(value: unknown): number | null {
    if (typeof value !== 'string' || !/^[1-9][0-9]{0,9}$/.test(value)) return null;
    const id = Number(value);
    return id <= 2_147_483_647 ? id : null;
}
