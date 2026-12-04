'use strict';
const { readFileSync } = require('node:fs');
const { createServer } = require('node:https');

const server = createServer(
  {
    key: readFileSync('/tls/upstream.key'),
    cert: readFileSync('/tls/upstream.crt'),
  },
  async (request, response) => {
    if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
      response.writeHead(404).end();
      return;
    }
    let body = '';
    for await (const chunk of request) body += chunk;
    const payload = JSON.parse(body);
    if (
      request.headers.authorization !== 'Bearer isolated-image-smoke-ai' ||
      payload.model !== 'release-smoke-model' ||
      !body.includes('Synthetic release smoke card')
    ) {
      response.writeHead(400).end();
      return;
    }
    console.log('SMOKE_UPSTREAM_GENERATION');
    response.writeHead(200, { 'content-type': 'application/json' }).end(
      JSON.stringify({
        choices: [
          {
            index: 0,
            finish_reason: 'stop',
            message: {
              role: 'assistant',
              content: 'Synthetic release smoke summary.',
            },
          },
        ],
      }),
    );
  },
);
server.listen(8443, '0.0.0.0');
