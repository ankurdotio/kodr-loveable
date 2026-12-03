const http = require("node:http");
const { createHash } = require("node:crypto");

const WS_MAGIC = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const PREFIX = process.env.PROJECT_LABEL ? `[${process.env.PROJECT_LABEL}] ` : "";

function decodeTextFrame(buffer) {
    if (buffer.length < 2) return null;
    const isMasked = (buffer[1] & 0x80) !== 0;
    const length = buffer[1] & 0x7f;
    if (length >= 126) return null;

    const offset = 2 + (isMasked ? 4 : 0);
    if (buffer.length < offset + length) return null;

    const payload = Buffer.allocUnsafe(length);
    if (isMasked) {
        const maskKey = buffer.subarray(2, 6);
        for (let i = 0; i < length; i += 1) {
            payload[i] = buffer[offset + i] ^ maskKey[i % 4];
        }
    } else {
        buffer.copy(payload, 0, offset, offset + length);
    }

    return {
        text: payload.toString("utf8"),
        bytesRead: offset + length
    };
}

function encodeTextFrame(text) {
    const payload = Buffer.from(text, "utf8");
    return Buffer.concat([Buffer.from([0x81, payload.length]), payload]);
}

function attachWebSocketHandler(server, serverLabel) {
    server.on("upgrade", (req, socket) => {
        const key = req.headers["sec-websocket-key"];
        if (!key) {
            socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
            return socket.destroy();
        }

        const accept = createHash("sha1").update(`${key}${WS_MAGIC}`).digest("base64");
        socket.write(
            "HTTP/1.1 101 Switching Protocols\r\n" +
            "Upgrade: websocket\r\n" +
            "Connection: Upgrade\r\n" +
            `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
        );

        let buffer = Buffer.alloc(0);
        socket.on("data", (chunk) => {
            buffer = Buffer.concat([buffer, chunk]);
            const frame = decodeTextFrame(buffer);
            if (!frame) return;
            buffer = buffer.subarray(frame.bytesRead);

            socket.write(encodeTextFrame(`${serverLabel}: ${frame.text}`));
        });
    });
}

const previewServer = http.createServer((req, res) => {
    res.end(`${PREFIX}Hello from Preview Server - Port 3000`);
});
attachWebSocketHandler(previewServer, `${PREFIX}Preview WS (3000)`);

const fsServer = http.createServer((req, res) => {
    res.end(`${PREFIX}Hello from File System Server - Port 8357`);
});
attachWebSocketHandler(fsServer, `${PREFIX}File System WS (8357)`);

previewServer.listen(3000, "0.0.0.0");
fsServer.listen(8357, "0.0.0.0");

console.log("Preview server running on port 3000");
console.log("File system server running on port 8357");
