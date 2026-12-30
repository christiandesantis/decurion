'use strict';

/** Every function that answers on a host or reaches one, by its name, so that a test does not depend on which file holds it. */

const parts = [
  'util/files',
  'util/programs',
  'util/text',
  'harness',
  'host/config',
  'host/context',
  'host/check',
  'host/folders',
  'host/state',
  'host/list',
  'host/find',
  'host/start',
  'host/steer',
  'host/read',
  'host/autodone',
  'host/reboot',
  'host',
  'reach',
  'reach/ssh',
  'reach/bundle',
];

module.exports = Object.assign({}, ...parts.map((name) => require(`../lib/${name}`)));
