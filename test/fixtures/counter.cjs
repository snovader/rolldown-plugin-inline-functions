// An export whose getter counts its reads, as a CommonJS module can have
let reads = 0;

Object.defineProperty(exports, 'SIZE', {
    enumerable: true,
    get() {
        reads += 1;
        return 2;
    }
});

exports.reads = () => reads;
