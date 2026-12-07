// Where the shared data lives. API_URL is the Apps Script web-app (/exec) URL of the Google Sheet.
// Leave it empty and the planner keeps working on this device only.
export const API_URL = "";

// Google Calendar (optional): OAuth Web client in project athar-sheet-sync. Not a secret.
export const GOOGLE_CLIENT_ID = "591310523775-bqs3n1l1m7m5cijinvsurosru4gfs04q.apps.googleusercontent.com";

// How often to look for changes other people made (ms).
export const PULL_EVERY = 30_000;

// Link to the Google Sheet itself (shown in Settings ▸ البيانات).
export const SHEET_URL = "";
