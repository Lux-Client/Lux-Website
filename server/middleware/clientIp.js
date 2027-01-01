/* The visitor's own IP address, for limits on guessing passwords and codes.

   The site runs behind Cloudflare, so req.ip is the address of a Cloudflare server that many
   visitors share. Cloudflare sends the real address in CF-Connecting-IP. That header is only
   believed when the request really came from Cloudflare: anybody who reaches the server directly
   could write whatever they like into it.
   Ranges: https://www.cloudflare.com/ips/ */

const net = require('net');
const { ipKeyGenerator } = require('express-rate-limit');

const RANGES = [
    '173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18',
    '108.162.192.0/18', '190.93.240.0/20', '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17',
    '162.158.0.0/15', '104.16.0.0/13', '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22',
    '2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32', '2405:8100::/32',
    '2a06:98c0::/29', '2c0f:f248::/32',
];

const cloudflare = new net.BlockList();
for (const range of RANGES) {
    const [address, bits] = range.split('/');
    cloudflare.addSubnet(address, Number(bits), address.includes(':') ? 'ipv6' : 'ipv4');
}

const plain = (ip) => String(ip || '').replace(/^::ffff:(?=\d+\.)/i, '');

function visitorIp(req) {
    const peer = plain(req.ip);
    const version = net.isIP(peer);
    if (!version || !cloudflare.check(peer, version === 6 ? 'ipv6' : 'ipv4')) return peer;
    const real = plain(req.headers && req.headers['cf-connecting-ip']).trim();
    return net.isIP(real) ? real : peer;
}

// Key for express-rate-limit (IPv6 addresses are grouped by network, one home has many of them).
const visitorKey = (req) => ipKeyGenerator(visitorIp(req) || 'unknown');

module.exports = { visitorIp, visitorKey };
