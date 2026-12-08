const path = require('node:path');
const { createApp } = require('./app');

const PORT = Number(process.env.PORT || 3002);
const DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'data.sqlite');

const { server } = createApp({ dbPath: DB_PATH });

server.listen(PORT, () => {
  console.log(`Conflict-Free Appointment Scheduler running at http://localhost:${PORT}`);
});
