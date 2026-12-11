import { jsonResponse } from './http-response.mjs';

export async function browserTransport(endpoint, body, signal) {
  const response = await fetch('/api/net/'+endpoint,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),signal});
  return jsonResponse(response, endpoint, {local:true});
}
