'use strict';
// Setari implicite ale portalului. Utilizatorul le poate schimba din
// Setari -> Portal, fara sa fie nevoie de un build nou.
module.exports = {
  DEFAULT_PORTAL: 'https://romaniahd.live/',
  // Trebuie sa fie identic cu "Package Name" din /ns-admin -> Settings,
  // altfel API-ul raspunde "Invalid Package Name".
  DEFAULT_APPLICATION_ID: 'com.asproiustudio.rohd',
  APP_NAME: 'RO HD',
  APP_VERSION: require('../../package.json').version
};
