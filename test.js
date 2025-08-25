import http from 'http';
http.createServer((req, res) => { res.writeHead(200); res.end('ok'); })
    .listen(3001, '0.0.0.0', () => console.log('test up on 3001'));