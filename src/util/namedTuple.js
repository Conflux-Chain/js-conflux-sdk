/**
 * Make a NamedTuple Class
 * @typedef {Object} NamedTuple
 * @template NamedTuple
 * @param {string[]} names
 * @returns {NamedTuple}
 *
 * @example
 * > Student = namedTuple('name', 'age')
 * > student = new Student('Tom', 18)
 * > Array.isArray(student)
 true
 * > student
 NamedTuple(name,age) [ 'Tom', 18 ]
 * > student.toObject()
 { name: 'Tom', age: 18 }
 * > student.name
 "Tom"
 * > student.age
 18
 * > student.age = 19
 Error: can not change element to a NamedTuple
 */
const RESERVED_TUPLE_KEYS = new Set(['length', 'toObject', 'toString', 'valueOf', '__proto__', 'constructor', 'prototype']);

function namedTuple(...names) {
  const _nameToIndex = Object.create(null);
  names.forEach((name, index) => {
    if (typeof name === 'string' && !RESERVED_TUPLE_KEYS.has(name)) {
      _nameToIndex[name] = index;
    }
  });

  class NamedTuple extends Array {
    constructor(...args) {
      super(args.length);
      args.forEach((v, i) => Reflect.set(this, i, v)); // XXX: new Array(0) === []

      return new Proxy(this, {
        has: (target, key) => {
          if (typeof key === 'string' && _nameToIndex[key] !== undefined) {
            return true;
          }
          return key in target;
        },
        get: (target, key) => {
          if (typeof key === 'string' && _nameToIndex[key] !== undefined) {
            return target[_nameToIndex[key]];
          }
          return target[key];
        },
        set: () => {
          throw new Error('can not change element to a NamedTuple');
        },
        deleteProperty: () => {
          throw new Error('can not delete element to a NamedTuple');
        },
      });
    }

    static get name() {
      return `NamedTuple(${names.join(',')})`;
    }

    static fromObject(object) {
      return new this(...names.map(name => object[name]));
    }

    toObject() {
      const obj = {};
      names.forEach((name, index) => {
        if (name !== '__proto__' && name !== 'constructor' && name !== 'prototype') {
          obj[name] = this[index];
        }
      });
      return obj;
    }
  }

  return NamedTuple;
}

module.exports = namedTuple;
