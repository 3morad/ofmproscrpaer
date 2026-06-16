import { chunk, sleep } from "../utils.js";

export class AirtableClient {
  constructor(config) {
    this.config = config;
    this.baseUrl = `https://api.airtable.com/v0/${config.baseId}`;
    this.minDelayMs = Math.ceil(1000 / Math.max(1, config.requestsPerSecond || 4));
    this.lastRequestAt = 0;
  }

  async batchUpsert(tableName, records, fieldsToMergeOn) {
    const cleanRecords = records.filter((record) => record && Object.keys(record.fields || {}).length);
    const responses = [];
    for (const batch of chunk(cleanRecords, Math.min(10, this.config.batchSize || 10))) {
      const response = await this.request("PATCH", tableName, {
        performUpsert: { fieldsToMergeOn },
        typecast: this.config.typecast,
        records: batch,
      });
      responses.push(...(response.records || []));
    }
    return responses;
  }

  async createRecords(tableName, records) {
    const out = [];
    for (const batch of chunk(records, Math.min(10, this.config.batchSize || 10))) {
      const response = await this.request("POST", tableName, {
        records: batch,
        typecast: this.config.typecast,
      });
      out.push(...(response.records || []));
    }
    return out;
  }

  async listRecords(tableName, { fields, pageSize = 100 } = {}) {
    const records = [];
    let offset;
    do {
      const params = new URLSearchParams();
      params.set("pageSize", String(pageSize));
      for (const field of fields || []) params.append("fields[]", field);
      if (offset) params.set("offset", offset);
      const data = await this.request("GET", `${tableName}?${params.toString()}`);
      records.push(...(data.records || []));
      offset = data.offset;
    } while (offset);
    return records;
  }

  async request(method, tableName, body) {
    await this.throttle();
    const queryIndex = tableName.indexOf("?");
    const name = queryIndex >= 0 ? tableName.slice(0, queryIndex) : tableName;
    const query = queryIndex >= 0 ? tableName.slice(queryIndex) : "";
    const url = `${this.baseUrl}/${encodeURIComponent(name)}${query}`;
    const response = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${this.config.token}`,
        "Content-Type": "application/json",
      },
      body: body ? JSON.stringify(body) : undefined,
    });

    const text = await response.text();
    let data = {};
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = { raw: text };
      }
    }

    if (!response.ok) {
      const message = data?.error?.message || data?.error?.type || text || response.statusText;
      throw new Error(`Airtable ${method} ${tableName} failed (${response.status}): ${message}`);
    }

    return data;
  }

  async throttle() {
    const elapsed = Date.now() - this.lastRequestAt;
    if (elapsed < this.minDelayMs) await sleep(this.minDelayMs - elapsed);
    this.lastRequestAt = Date.now();
  }
}
