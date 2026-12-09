'use strict';
const fs = require('fs');
const path = require('path');
const { app } = require('electron');

// Store JSON simplu in %APPDATA%/RO HD/rohd-config.json
class Store {
  constructor(name = 'rohd-config') {
    this.file = path.join(app.getPath('userData'), name + '.json');
    this.data = this._read();
  }
  _read() {
    try {
      return JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      return {};
    }
  }
  get(key, fallback = null) {
    return this.data[key] === undefined ? fallback : this.data[key];
  }
  set(key, value) {
    this.data[key] = value;
    this._flush();
  }
  delete(key) {
    delete this.data[key];
    this._flush();
  }
  all() {
    return { ...this.data };
  }
  _flush() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2), 'utf8');
    } catch (e) {
      console.error('[store] nu pot scrie configul:', e.message);
    }
  }
}

module.exports = Store;
