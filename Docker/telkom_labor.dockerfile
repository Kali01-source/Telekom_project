FROM kathara/frr

RUN apt-get update && \
    apt-get install -y kea-dhcp4-server && \
    apt-get install -y apache2 && \
    apt-get install bind9 bind9-utils -y && \
    setcap 'cap_net_bind_service,cap_net_raw=+ep' /usr/sbin/kea-dhcp4