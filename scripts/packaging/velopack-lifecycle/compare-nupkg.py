import hashlib
import json
import sys
import zipfile


def entry_sha256(archive, info):
    digest = hashlib.sha256()
    with archive.open(info) as stream:
        while True:
            chunk = stream.read(1024 * 1024)
            if not chunk:
                break
            digest.update(chunk)
    return digest.hexdigest()


def main():
    expected_path, actual_path, report_path = sys.argv[1:4]
    report = {
        'expected': expected_path,
        'actual': actual_path,
        'missingEntries': [],
        'extraEntries': [],
        'contentMismatches': [],
        'metadataDifferenceCounts': {},
        'passed': False,
    }
    with zipfile.ZipFile(expected_path) as expected, zipfile.ZipFile(actual_path) as actual:
        expected_infos = {info.filename: info for info in expected.infolist()}
        actual_infos = {info.filename: info for info in actual.infolist()}
        missing_names = sorted(set(expected_infos) - set(actual_infos))
        extra_names = sorted(set(actual_infos) - set(expected_infos))
        report['missingEntries'] = [name for name in missing_names if not name.endswith('/')]
        report['extraEntries'] = [name for name in extra_names if not name.endswith('/')]
        report['directoryEntriesAbsentAfterDelta'] = [
            name for name in missing_names if name.endswith('/')
        ]
        metadata_fields = [
            'date_time',
            'compress_type',
            'comment',
            'extra',
            'create_system',
            'create_version',
            'extract_version',
            'flag_bits',
            'external_attr',
            'internal_attr',
        ]
        for field in metadata_fields:
            report['metadataDifferenceCounts'][field] = 0
        for name in sorted(set(expected_infos) & set(actual_infos)):
            expected_info = expected_infos[name]
            actual_info = actual_infos[name]
            expected_hash = entry_sha256(expected, expected_info)
            actual_hash = entry_sha256(actual, actual_info)
            if expected_hash != actual_hash:
                report['contentMismatches'].append(
                    {
                        'name': name,
                        'expectedSha256': expected_hash,
                        'actualSha256': actual_hash,
                        'expectedSize': expected_info.file_size,
                        'actualSize': actual_info.file_size,
                    }
                )
            for field in metadata_fields:
                if getattr(expected_info, field) != getattr(actual_info, field):
                    report['metadataDifferenceCounts'][field] += 1
        report['expectedEntryCount'] = len(expected_infos)
        report['actualEntryCount'] = len(actual_infos)
        report['comparedEntryCount'] = len(set(expected_infos) & set(actual_infos))
        report['passed'] = not (
            report['missingEntries'] or report['extraEntries'] or report['contentMismatches']
        )
    with open(report_path, 'w', encoding='utf-8') as stream:
        json.dump(report, stream, ensure_ascii=False, indent=2)
        stream.write('\n')
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0 if report['passed'] else 1


if __name__ == '__main__':
    sys.exit(main())
