'use strict';

const { createHash, randomUUID, timingSafeEqual } = require('node:crypto');
const baseUrl = 'https://openapi.api.govee.com/router/api/v1';
const sku = 'H60A1';
const colorType = 'devices.capabilities.color_setting';
const brightnessType = 'devices.capabilities.range';
const powerType = 'devices.capabilities.on_off';
const digest = value => createHash('sha256').update(value).digest();
let cachedDevice;

class DeviceError extends Error {
  constructor(status, message, retryAfter) {
    super(message);
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

async function goveeFetch(path, apiKey, body) {
  const response = await fetch(baseUrl + path, {
    method: body ? 'POST' : 'GET',
    headers: {'Govee-API-Key': apiKey, 'Content-Type': 'application/json'},
    signal: AbortSignal.timeout(body ? 5000 : 15000),
    ...(body && {body: JSON.stringify(body)})
  });
  if (response.status === 429) {
    throw new DeviceError(429, 'Ceiling Light control is rate limited. Wait a moment and try again.', response.headers.get('Retry-After'));
  }
  if (!response.ok) throw new DeviceError(502, 'The Ceiling Light did not respond. Check the fixture in Govee Home.');
  const result = await response.json();
  if (result.code === 429) throw new DeviceError(429, 'Ceiling Light control is rate limited. Wait a moment and try again.');
  if (result.code !== 200 || (result.payload?.code !== undefined && result.payload.code !== 200)) {
    throw new DeviceError(502, 'The Ceiling Light command was rejected. Check the fixture in Govee Home.');
  }
  return result;
}

function capabilityRange(capability, minimum, maximum) {
  const range = capability?.parameters?.range;
  if (!Number.isInteger(range?.min) || !Number.isInteger(range?.max)) return null;
  const min = Math.max(minimum, range.min), max = Math.min(maximum, range.max);
  return min <= max ? {min, max} : null;
}

async function discover(apiKey, deviceId) {
  const key = apiKey + '\n' + deviceId;
  if (cachedDevice?.key === key && cachedDevice.expires > Date.now()) return cachedDevice.info;
  const {data} = await goveeFetch('/user/devices', apiKey);
  const device = Array.isArray(data) && data.find(entry => entry.sku === sku && entry.device === deviceId);
  if (!device) throw new DeviceError(404, 'The configured H60A1 was not found in this Govee account.');
  const lookup = (type, instance) => device.capabilities?.find(capability => capability.type === type && capability.instance === instance);
  const temperature = capabilityRange(lookup(colorType, 'colorTemperatureK'), 1, 10000);
  const brightness = capabilityRange(lookup(brightnessType, 'brightness'), 1, 100);
  const power = lookup(powerType, 'powerSwitch');
  if (!temperature || !brightness || !lookup(colorType, 'colorRgb') || !power?.parameters?.options?.some(option => option.value === 1)) {
    throw new DeviceError(409, 'The Ceiling Light is missing a required color, white, brightness, or power control.');
  }
  const info = {name: device.deviceName || 'Govee H60A1', temperature, brightness};
  cachedDevice = {key, expires: Date.now()+300000, info};
  return info;
}

function controlCommands(body, info) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  if (Object.keys(body).some(key => !['on','mode','value','brightness'].includes(key))) return null;
  if ('on' in body && body.on !== true) return null;
  const inRange = (value, range) => Number.isInteger(value) && value >= range.min && value <= range.max;
  const commands = [];
  if (body.on) commands.push({type:powerType, instance:'powerSwitch', value:1});
  if ('mode' in body || 'value' in body) {
    if (body.mode === 'color' && inRange(body.value, {min:1, max:0xffffff})) {
      commands.push({type:colorType, instance:'colorRgb', value:body.value});
    } else if (body.mode === 'white' && inRange(body.value, info.temperature)) {
      commands.push({type:colorType, instance:'colorTemperatureK', value:body.value});
    } else return null;
  }
  if ('brightness' in body) {
    if (!inRange(body.brightness, info.brightness)) return null;
    commands.push({type:brightnessType, instance:'brightness', value:body.brightness});
  }
  return commands.length ? commands : null;
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!['GET', 'POST'].includes(req.method)) {
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({error:'Method unavailable.'});
  }
  const {ALBUM_GLOW_PAIRING_CODE:pairingCode, GOVEE_API_KEY:apiKey, GOVEE_DEVICE_ID:deviceId} = process.env;
  if (!pairingCode || pairingCode.length < 24 || !apiKey || !deviceId) {
    return res.status(503).json({error:'Ceiling Light setup is incomplete on this deployment.'});
  }
  if (!timingSafeEqual(digest(req.headers.authorization || ''), digest('Bearer '+pairingCode))) {
    return res.status(401).json({error:'Check your Album Glow pairing code.'});
  }
  if (req.method === 'POST' && !/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
    return res.status(415).json({error:'Send a JSON command.'});
  }
  try {
    const info = await discover(apiKey, deviceId);
    if (req.method === 'GET') return res.status(200).json(info);
    const commands = controlCommands(req.body, info);
    if (!commands) return res.status(400).json({error:'Unsupported Ceiling Light command.'});
    for (const capability of commands) {
      await goveeFetch('/device/control', apiKey, {requestId:randomUUID(), payload:{sku, device:deviceId, capability}});
    }
    return res.status(200).json({ok:true});
  } catch (error) {
    if (error instanceof DeviceError) {
      if (error.retryAfter && /^\d+$/.test(error.retryAfter)) res.setHeader('Retry-After', error.retryAfter);
      return res.status(error.status).json({error:error.message});
    }
    return res.status(502).json({error:'Could not reach the Ceiling Light service. Try again in a moment.'});
  }
};
